// End-to-end validation of the phase 2 flow (the criterion from docs/06): from a
// DUT in examples/ to a generated QuickUVM testbench, exclusively through the mutations
// that the extension's actions would produce (yamlops) — no hand-written YAML.
// Requires quick-uvm installed (or importable via python): npm run test:e2e
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

/** the full paths of the generated files (recursive) */
function listFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...listFiles(p));
    } else {
      out.push(p);
    }
  }
  return out;
}

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-"));
await esbuild.build({
  entryPoints: ["src/yamlops.ts"],
  outfile: join(outDir, "yamlops.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
const ops = await import(pathToFileURL(join(outDir, "yamlops.mjs")));

// The extension supports quick-uvm 1.10.0 and newer (`MIN_GENERATOR`, D38): the
// facts held here are that generator's, so an older one, or one whose version
// cannot be read, is refused rather than half-tested. The version is said to the
// rules as the extension says it (a rule limited to the generators before a
// later fix is then asked in the direction true for THIS generator).
const GEN = ops.parseGeneratorVersion(quickUvm(["--version"]).stdout ?? "");
ops.setGeneratorVersion(GEN);
if (!GEN || ops.generatorBelowMinimum()) {
  console.error(
    `e2e: quick-uvm ${GEN ?? "of an unreadable version"} is installed — the extension (and this suite) needs ${ops.MIN_GENERATOR} or newer`
  );
  process.exit(1);
}
console.log(`  (quick-uvm ${GEN})`);
await esbuild.build({
  entryPoints: ["src/benchid.ts"],
  outfile: join(outDir, "benchid.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const guards = await import(pathToFileURL(join(outDir, "benchid.mjs")));

function quickUvm(args, cwd) {
  const env = { ...process.env, PYTHONUTF8: "1" };
  let r = spawnSync("quick-uvm", args, { cwd, env, encoding: "utf8" });
  if (r.error?.code === "ENOENT") {
    // the extension's fallback: the installed module, via python (generate.ts)
    r = spawnSync(
      "python",
      ["-c", "from quick_uvm.cli import main; main()", ...args],
      { cwd, env, encoding: "utf8" }
    );
  }
  return r;
}

// the variant that does NOT throw: for the scenarios that are EXPECTED to fail
// (quick-uvm constraints). Returns {status, out} for a composed top.
function quickUvmComposed(topText, producerText, consumerText) {
  const dir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-comp-"));
  writeFileSync(join(dir, "sys_top.quickuvm.yaml"), topText);
  writeFileSync(join(dir, "producer.quickuvm.yaml"), producerText);
  writeFileSync(join(dir, "consumer.quickuvm.yaml"), consumerText);
  const r = quickUvm(
    ["generate", "-c", join(dir, "sys_top.quickuvm.yaml"), "-o", join(dir, "tb")],
    dir
  );
  return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

// A mutation applied AROUND the composition's walls. The mutations refuse to
// put on a composition's top what the generator refuses there (`compGuarded`,
// src/yamlops.ts), and a scenario still has to WRITE that shape to ask the
// generator about it: the `subenvs:` key is hidden while `fn` runs.
function aroundComposition(text, fn) {
  const hidden = text.replace(/^subenvs:/m, "zz_subenvs:");
  assert.notEqual(hidden, text, "aroundComposition: the text has no `subenvs:`");
  const out = fn(hidden).replace(/^zz_subenvs:/m, "subenvs:");
  assert.ok(/^subenvs:/m.test(out), "aroundComposition: `subenvs:` was lost");
  return out;
}

// ---------------------------------------------------------------------------
// THE ELABORATION LINT (Nov 2026). `quick-uvm generate` exiting 0 proves the
// config VALIDATES, not that the bench elaborates: the tutorial bench itself was
// generated cleanly for months with `.rst_n(cmd_if_inst.rst_n)` in tb_top and no
// `rst_n` in `cmd_if` (xmelab *E,CUVUNF on the first real compile). This script
// cannot run a simulator, so it checks the generated TEXT: every signal the top
// connects to a DUT port must be declared — in the top itself (a bare net) or in
// the interface it is taken from (`<inst>.<signal>`). `generate()` runs it on
// every bench of every scenario.

const stripComments = (sv) =>
  sv.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");

/** the index just past the `)` that closes the `(` at `open`, or -1 */
function closeParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") {
      depth += 1;
    } else if (text[i] === ")") {
      depth -= 1;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return -1;
}

/** removes every `#( ... )` group (parameter assignments, balanced): a DUT's
 *  `#(.W(WIDTH))` is not a port connection, `clkgen #(10) ck (clk)` is an instance */
function stripParamLists(text) {
  let out = "";
  let i = 0;
  for (;;) {
    const m = /#\s*\(/.exec(text.slice(i));
    if (!m) {
      return out + text.slice(i);
    }
    const open = i + m.index + m[0].length - 1;
    const close = closeParen(text, open);
    if (close < 0) {
      return out + text.slice(i);
    }
    out += text.slice(i, i + m.index) + " ";
    i = close;
  }
}

/** the DECLARATIONS of an interface / of the top: comments, clocking blocks and
 *  modports removed (they REFERENCE signals), and the `[...]` ranges with them
 *  (a name inside a dimension is a use, not a declaration) */
function declText(sv) {
  return stripComments(sv)
    .replace(/\bclocking\b[\s\S]*?\bendclocking\b/g, " ")
    .replace(/\bmodport\b[^;]*;/g, " ")
    .replace(/\[[^\]]*\]/g, " ");
}

const NOT_A_TYPE =
  "begin|end|else|assign|if|initial|final|always\\w*|return|posedge|negedge|repeat|wait|forever|fork|join\\w*|module|interface|import|typedef|parameter|localparam";

function declares(sv, sig) {
  const s = sig.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const text = declText(sv);
  return (
    // `logic a, sig;`  /  `interface x (input clk, input sig);` — up to the end of
    // the declaration, and never into an initialiser (`logic a = sig;` USES sig)
    new RegExp(
      `\\b(?:input|output|inout|logic|wire|bit|reg|var|tri\\w*)\\b[^;)=]*\\b${s}\\b`
    ).test(text) ||
    // a user-typed signal, `my_struct_t sig;` — type and name on ONE line, and the
    // "type" is not a keyword (`begin` + newline + `sig = ...;` is an assignment)
    new RegExp(
      `(?:^|[;\\n])[ \\t]*(?!(?:${NOT_A_TYPE})\\b)[A-Za-z_]\\w*(?:::\\w+)?[ \\t]+${s}\\b[ \\t]*[;,]`
    ).test(text)
  );
}

/**
 * Returns the problems of a generated bench (empty = clean), the DUT port
 * connections it found as `{port, expr}`, and the top files. `extraRoots`: more
 * directories to look for interface files in (a bench that consumes a VIP by
 * reference instantiates interfaces generated elsewhere).
 */
function lintDutConnections(tbDir, extraRoots = []) {
  const files = listFiles(tbDir);
  const elsewhere = extraRoots.flatMap((d) => listFiles(d));
  const problems = [];
  const connections = [];
  const tops = files.filter(
    (f) => /\.sv$/.test(f) && /pragma quickuvm custom dut_connections begin/.test(readFileSync(f, "utf8"))
  );
  for (const topFile of tops) {
    const raw = readFileSync(topFile, "utf8");
    const top = stripComments(raw);
    // `<type> <inst> (` — the instances of the top, by name (parameter lists gone)
    const typeOf = new Map();
    for (const m of stripParamLists(top).matchAll(/^\s*([A-Za-z_]\w*)\s+([A-Za-z_]\w*)\s*\(/gm)) {
      typeOf.set(m[2], m[1]);
    }
    const blocks = raw.matchAll(
      /pragma quickuvm custom dut_connections begin([\s\S]*?)\/\/ pragma quickuvm custom dut_connections end/g
    );
    for (const b of blocks) {
      const body = stripParamLists(stripComments(b[1]));
      for (const c of body.matchAll(/\.([A-Za-z_]\w*)\s*\(/g)) {
        const open = c.index + c[0].length - 1;
        const close = closeParen(body, open);
        if (close < 0) {
          problems.push(`${basename(topFile)}: .${c[1]}( — unbalanced parentheses`);
          continue;
        }
        const port = c[1];
        const expr = body.slice(open + 1, close - 1).trim();
        connections.push({ port, expr });
        // sized literals (`8'hFF`, `'0`) are not names
        const names = expr
          .replace(/\d*'[sS]?[bBdDhHoO]?[0-9a-fA-F_xXzZ?]+/g, " ")
          .match(/[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/g);
        for (const ref of names ?? []) {
          const [head, ...rest] = ref.split(".");
          if (!rest.length) {
            if (!declares(top, head)) {
              problems.push(`${basename(topFile)}: .${port}(${expr}) — net \`${head}\` is not declared in the top`);
            }
            continue;
          }
          const type = typeOf.get(head);
          if (!type) {
            problems.push(`${basename(topFile)}: .${port}(${expr}) — \`${head}\` is not an instance of the top`);
            continue;
          }
          const ifFile =
            files.find((f) => basename(f) === `${type}.sv`) ??
            elsewhere.find((f) => basename(f) === `${type}.sv`);
          if (!ifFile) {
            problems.push(`${basename(topFile)}: .${port}(${expr}) — no ${type}.sv found for \`${head}\``);
            continue;
          }
          if (!declares(readFileSync(ifFile, "utf8"), rest[0])) {
            problems.push(
              `${basename(topFile)}: .${port}(${expr}) — ${type}.sv declares no signal \`${rest[0]}\``
            );
          }
        }
      }
    }
  }
  return { problems, connections, tops };
}

// THE LINT IS TESTED TOO (the adversarial review found five holes in its first
// cut, each on a synthetic top — they are the cases below). A lint that passes
// everything is worse than none: it is what "green" would have meant.
{
  const lintOf = (topBody, ifBody, extra = {}) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-lint-"));
    writeFileSync(
      join(d, "tb_top.sv"),
      `module tb_top;\n  logic clk;\n${topBody.pre ?? ""}\n  a_if a_if_inst (clk);\n` +
        `  // pragma quickuvm custom dut_connections begin\n${topBody.dut}\n` +
        `  // pragma quickuvm custom dut_connections end\nendmodule\n`
    );
    if (ifBody !== null) {
      writeFileSync(join(d, "a_if.sv"), `interface a_if (input clk);\n${ifBody}\nendinterface\n`);
    }
    for (const [f, t] of Object.entries(extra)) {
      writeFileSync(join(d, f), t);
    }
    return lintDutConnections(d).problems;
  };
  const IF = "  logic [7:0] din;\n  clocking cb1 @(posedge clk);\n    output din;\n    input rst_n;\n  endclocking";
  // clean: a parameterised DUT is not a list of port connections
  assert.deepEqual(
    lintOf({ dut: "  demo #(.W(WIDTH), .D(4)) dut_inst (\n    .din(a_if_inst.din),\n    .clk(clk)  );" }, IF),
    []
  );
  // a name the clocking block merely REFERENCES is not declared
  assert.equal(lintOf({ dut: "  demo dut_inst (.rst_n(a_if_inst.rst_n));" }, IF).length, 1);
  // ... also inside a parenthesised / concatenated expression
  assert.equal(lintOf({ dut: "  demo dut_inst (.rst_n(~(a_if_inst.rst_n)), .din({a_if_inst.din, 1'b0}));" }, IF).length, 1);
  // an ASSIGNMENT after `begin` is not a declaration of the net
  assert.equal(
    lintOf({ pre: "  initial begin\n    rst_n = 1'b0;\n  end", dut: "  demo dut_inst (.rst_n(rst_n));" }, IF).length,
    1
  );
  // a name in another declaration's INITIALISER or DIMENSION is not declared
  assert.equal(lintOf({ pre: "  logic other = rst_n;", dut: "  demo dut_inst (.rst_n(rst_n));" }, IF).length, 1);
  assert.equal(lintOf({ dut: "  demo dut_inst (.x(a_if_inst.W));" }, "  logic [W-1:0] din;").length, 1);
  // declared for real: a net of the top, an interface port, a user-typed signal
  assert.deepEqual(
    lintOf(
      { pre: "  logic rst_n;", dut: "  demo dut_inst (.rst_n(rst_n), .p(a_if_inst.pkt), .q(a_if_inst.r2));" },
      "  pkt_t pkt;\n  wire r1, r2;"
    ),
    []
  );
  // an instance of the top that is no interface we can read is a problem, not a pass
  assert.equal(lintOf({ dut: "  demo dut_inst (.x(ghost_inst.x), .y(a_if_inst.din));" }, IF).length, 1);
  assert.equal(lintOf({ dut: "  demo dut_inst (.y(a_if_inst.din));" }, null).length, 1);
  console.log("  ok    lint: the elaboration lint catches its own review cases");
}

function generate(name, yamlText, expectFiles, extraFiles = {}) {
  const dir = mkdtempSync(join(tmpdir(), `quickuvm-e2e-${name}-`));
  const cfg = join(dir, `${name}.quickuvm.yaml`);
  writeFileSync(cfg, yamlText);
  // the H1 composition's child configs, next to the top config (docs/03)
  for (const [file, text] of Object.entries(extraFiles)) {
    writeFileSync(join(dir, file), text);
  }
  const r = quickUvm(["generate", "-c", cfg, "-o", join(dir, "tb")], dir);
  if (r.status !== 0) {
    console.error(r.stdout ?? "");
    console.error(r.stderr ?? "");
    throw new Error(`quick-uvm generate failed for ${name} (${r.status})`);
  }
  for (const f of expectFiles) {
    assert.ok(existsSync(join(dir, "tb", f)), `${f} is missing (in ${dir})`);
  }
  // exit 0 is not enough — see lintDutConnections (interfaces generated outside
  // `tb/`, e.g. a VIP copied next to the config, are looked up in the scenario dir)
  const lint = lintDutConnections(join(dir, "tb"), [dir]);
  assert.deepEqual(
    lint.problems,
    [],
    `${name}: the generated top connects the DUT to signals that do not exist (in ${dir})`
  );
  console.log(`  ok    ${name}: testbench generated (${expectFiles.length}+ files) in ${dir}`);
  return dir;
}

// --- scenario 1: combinational adder (equivalent of the actions on examples/)
// setDut: no clock candidate -> combinational (confirmed in QuickPick);
// createAgentFromPins on {din, dout}: din -> inputs, dout -> outputs.
{
  let text = ops.newConfigText("adder");
  text = ops.setDut(text, {
    module: "adder",
    clock: null,
    reset: null,
    resetActiveLow: true,
    combinational: true,
  });
  text = ops.createAgent(text, {
    name: "a",
    inputs: [{ name: "din", width: 8 }],
    outputs: [{ name: "dout", width: 8 }],
  });
  generate("adder", text, [
    "adder.sv",
    "a_if.sv",
    "a_seq_item.svh",
    "a_driver.svh",
    "adder_scoreboard.svh",
    "tb_top.sv",
  ]);
}

// --- scenario 2: sequential soc_top — clk/rst_n heuristic, agent on
// din/sum/inv, ch_out (unpacked array) excluded and explicitly ignored, and
// the bus interface port stays unmapped (configured separately).
{
  let text = ops.newConfigText("soc_top");
  text = ops.setDut(text, {
    module: "soc_top",
    clock: "clk",
    reset: "rst_n",
    resetActiveLow: true,
    combinational: false,
  });
  text = ops.createAgent(text, {
    name: "datapath",
    inputs: [{ name: "din", width: 8 }],
    outputs: [
      { name: "sum", width: 8 },
      { name: "inv", width: 8 },
    ],
  });
  text = ops.ignorePorts(text, ["ch_out"]);
  // slice 2 of the verification view: a coverage collector + a single-stream
  // scoreboard added through the editing mutations (equivalent of the palette)
  text = ops.addCoverage(text, "datapath");
  text = ops.addScoreboard(text, { name: "sbd", source: "datapath" });
  generate("soc_top", text, [
    "soc_top.sv",
    "datapath_if.sv",
    "datapath_monitor.svh",
    "datapath_cov.svh",
    "soc_top_scoreboard.svh",
    "soc_top_env.svh",
    "tb_top.sv",
  ]);
}

// --- scenario 3: H1 composition (createSubenv, docs/03) — the top references three
// child blocks through their own configs, also built exclusively through
// yamlops (equivalent of the skeleton created by the action + the agent configured
// later by the user, the recursive flow). Two combinational + one with a
// clock: the clocked children (single-clock, at most one reset) are accepted by
// QuickUVM from the M1 clocked-subenv slice (verified on HEAD, Jul. 2026).
{
  const comb = (m) => ({
    module: m,
    clock: null,
    reset: null,
    resetActiveLow: true,
    combinational: true,
  });
  const clocked = (m) => ({
    module: m,
    clock: "clk",
    reset: "rst_n",
    resetActiveLow: true,
    combinational: false,
  });
  const child = (m, w, dut) =>
    ops.createAgent(ops.setDut(ops.newConfigText(m), dut(m)), {
      name: `${m}_a`,
      inputs: [{ name: "din", width: w }],
      outputs: [{ name: "dout", width: w }],
    });
  let top = ops.setDut(ops.newConfigText("soc_top"), {
    module: "soc_top",
    clock: "clk",
    reset: "rst_n",
    resetActiveLow: true,
    combinational: false,
  });
  top = ops.createSubenvs(top, [
    { name: "u_add", config: "adder.quickuvm.yaml", params: {} },
    { name: "u_inv", config: "inverter.quickuvm.yaml", params: {} },
    { name: "u_ch", config: "chan.quickuvm.yaml", params: {} },
  ]);
  const compDir = generate(
    "soc_top",
    top,
    [
      "tb_top.sv",
      "run.f",
      "soc_top_env.svh",
      "soc_top_virtual_sequencer.svh",
      "adder_env_pkg.sv",
      "adder_a_agent.svh",
      "inverter_env_pkg.sv",
      "inverter_scoreboard.svh",
      "chan_env_pkg.sv",
      "chan_a_agent.svh",
    ],
    {
      "adder.quickuvm.yaml": child("adder", 8, comb),
      "inverter.quickuvm.yaml": child("inverter", 8, comb),
      "chan.quickuvm.yaml": child("chan", 16, clocked),
    }
  );
  // THE CLOCKED LEAF'S RESET IS CONNECTED. In a composition the old shape failed
  // differently, and more quietly: a leaf whose reset was not `external` got NO
  // reset connection at all in the subsystem top (the port left floating — no
  // elaboration error, a DUT that is never reset). With the reset setDut writes
  // now, the top declares a per-leaf net, drives it and connects it.
  const comp = lintDutConnections(join(compDir, "tb"));
  const chanRst = comp.connections.filter((c) => c.port === "rst_n");
  assert.deepEqual(chanRst.map((c) => c.expr), ["u_ch_rst_n"],
    "the clocked leaf's reset port is not connected in the subsystem top");
  assert.match(readFileSync(comp.tops[0], "utf8"), /u_ch_rst_n = 1'b1;\s*\/\/ deassert/);
  console.log("  ok    composition: the clocked leaf's reset is declared, driven and connected in tb_top");
}

// --- scenario 4: DELETION (slice 2 of the verification view) — removeAgent's
// cascade verified against the REAL generator. The test's value: if the
// deletion left a dead reference (a scoreboard with monitor == the deleted
// agent, an orphan coverage entry), QuickUVM's Pydantic would REFUSE the
// config and `generate` would exit != 0 — the pure yamlops tests cannot catch
// that. In addition, the artifacts of the deleted components must DISAPPEAR.
{
  const soc = {
    module: "soc_top",
    clock: "clk",
    reset: "rst_n",
    resetActiveLow: true,
    combinational: false,
  };
  let text = ops.setDut(ops.newConfigText("soc_top"), soc);
  text = ops.createAgent(text, {
    name: "cmd",
    inputs: [{ name: "din", width: 8 }],
    outputs: [],
  });
  text = ops.createAgent(text, {
    name: "rsp",
    inputs: [],
    outputs: [
      { name: "sum", width: 8 },
      { name: "inv", width: 8 },
    ],
  });
  text = ops.ignorePorts(text, ["ch_out"]);
  text = ops.addCoverage(text, "cmd");
  text = ops.addCoverage(text, "rsp");
  // two-stream scoreboard: the monitor is `rsp` — deleting it must also take
  // the scoreboard, otherwise a dead reference remains
  text = ops.addScoreboard(text, {
    name: "sbd",
    source: "cmd",
    monitor: "rsp",
    match: "in_order",
  });
  text = ops.addVirtualSequence(text, {
    name: "smoke",
    mode: "sequential",
    steps: [{ agent: "cmd", sequence: "cmd_seq" }],
  });

  // baseline: both agents and their coverages exist
  const beforeDir = generate("soc_top", text, [
    "cmd_if.sv",
    "cmd_cov.svh",
    "rsp_if.sv",
    "rsp_cov.svh",
  ]);
  const before = listFiles(join(beforeDir, "tb")).map((f) => basename(f));
  assert.ok(before.some((f) => f.startsWith("rsp_")), "the baseline has no rsp_* artifacts");

  // deleting the `rsp` agent (the gesture from the diagram), with cascade
  const afterAgent = ops.removeAgent(text, "rsp");
  const cfg = ops.parseQuvm(afterAgent);
  assert.deepEqual(cfg.agents.map((a) => a.name), ["cmd"]);
  assert.deepEqual(cfg.analysis.coverage, ["cmd"]); // rsp's coverage fell away
  assert.equal(cfg.analysis.scoreboards, undefined); // sbd had monitor=rsp
  assert.deepEqual(cfg.virtual_sequences.map((v) => v.name), ["smoke"]); // only cmd

  // the real generator ACCEPTS the remaining config (if a dead reference had
  // remained — sbd with monitor=rsp — Pydantic would have refused it), and the
  // deleted agent's artifacts disappear
  const afterDir = generate("soc_top", afterAgent, ["cmd_if.sv", "cmd_cov.svh"]);
  const orphans = listFiles(join(afterDir, "tb"))
    .map((f) => basename(f))
    .filter((f) => f.startsWith("rsp_"));
  assert.deepEqual(orphans, [], `rsp_* artifacts left behind: ${orphans.join(", ")}`);
  console.log("  ok    deletion: removeAgent(rsp) — the cascade is accepted by the generator, rsp_* are gone");

  // Deleting the LAST element from `analysis`: the block must stay EMPTY
  // (`analysis: {}`), so that QuickUVM stays in DECLARED mode. If we cleaned it,
  // it would fall into DEFAULT mode and REVIVE a scoreboard + a coverage
  // auto-wired to the primary agent — i.e. you delete something and get back
  // more (a real regression caught exactly here; see `keepAnalysis` in yamlops).
  const afterCov = ops.removeCoverage(afterAgent, "cmd");
  assert.deepEqual(ops.parseQuvm(afterCov).analysis, {}, "the analysis block did not stay empty");
  const covDir = generate("soc_top", afterCov, ["cmd_if.sv"]);
  const envPath = listFiles(join(covDir, "tb")).find((f) =>
    basename(f).endsWith("_env.svh")
  );
  const env = readFileSync(envPath, "utf8");
  assert.ok(
    !/wired to primary agent/i.test(env),
    `QuickUVM fell into IMPLICIT mode and revived the defaults:\n${env}`
  );
  assert.ok(
    !/\b\w+_cov\s+cov\b/.test(env),
    `the deleted coverage collector was revived in the env:\n${env}`
  );
  console.log("  ok    deletion: an emptied analysis stays `{}` — the defaults are not revived");
}

// --- scenario 5: WHITEBOX PROBE (K2, slice 3) — the probe built by the
// extension's gesture (the path RELATIVE to the DUT instance, the width from the model) actually reaches
// the XMR in tb_top. Also checks the H1 constraint, which is the reason
// why `proposeProbe` refuses the gesture on a subsystem bench.
{
  const soc = {
    module: "soc_top",
    clock: "clk",
    reset: "rst_n",
    resetActiveLow: true,
    combinational: false,
  };
  let text = ops.setDut(ops.newConfigText("soc_top"), soc);
  text = ops.createAgent(text, {
    name: "dp",
    inputs: [{ name: "din", width: 8 }],
    outputs: [{ name: "sum", width: 8 }],
  });
  text = ops.ignorePorts(text, ["ch_out", "inv"]);
  // probe on the INTERNAL adder's output: the path is relative to the DUT instance
  text = ops.addProbe(text, { name: "add_out", path: "u_add.dout", width: 8 });

  const dir = generate("soc_top", text, ["soc_top_probe_if.sv"]);
  const files = listFiles(join(dir, "tb"));
  const tb = readFileSync(
    files.find((f) => basename(f) === "tb_top.sv"),
    "utf8"
  );
  // the XMR: quick-uvm pastes the path VERBATIM after `dut_inst.`
  assert.ok(
    /assign\s+probe_if\.add_out\s*=\s*dut_inst\.u_add\.dout\s*;/.test(tb),
    `the probe's XMR is missing from tb_top:\n${tb}`
  );
  // without coverage: the probe monitor is NOT generated
  assert.ok(
    !files.some((f) => basename(f) === "soc_top_probe_monitor.svh"),
    "probe_monitor was generated although no probe asks for coverage"
  );
  console.log("  ok    probe: XMR `probe_if.add_out = dut_inst.u_add.dout` in tb_top");

  // coverage: true on a probe => the probe monitor appears in env
  const withCov = ops.addProbe(text, {
    name: "busy",
    path: "u_inv.dout",
    width: 8,
    coverage: true,
  });
  const covDir = generate("soc_top", withCov, ["soc_top_probe_monitor.svh"]);
  assert.ok(
    listFiles(join(covDir, "tb")).some((f) => basename(f) === "soc_top_probe_if.sv"),
    "probe_if is missing for the probe with coverage"
  );
  console.log("  ok    probe: coverage: true -> soc_top_probe_monitor.svh");

  // deleting the probe: its artifacts disappear, the rest is generated cleanly
  const noProbe = ops.removeProbe(text, "add_out");
  assert.equal(ops.parseQuvm(noProbe).probes, undefined);
  const delDir = generate("soc_top", noProbe, ["tb_top.sv"]);
  assert.ok(
    !listFiles(join(delDir, "tb")).some((f) => basename(f).startsWith("soc_top_probe")),
    "the probe's artifacts were left behind after removeProbe"
  );
  console.log("  ok    probe: removeProbe -> the probe's artifacts disappear");

  // H1 (the reason for proposeProbe's refusal): quick-uvm REFUSES probes+subenvs
  // (the mutations refuse it in both orders — a probed top is not composed, a
  // composition takes no probe: scenario 21 — so the shape is written around them)
  let h1 = ops.setDut(ops.newConfigText("soc_top"), soc);
  h1 = ops.createSubenvs(h1, [
    { name: "u_add", config: "adder.quickuvm.yaml", params: {} },
  ]);
  assert.throws(() => ops.addProbe(h1, { name: "x", path: "u_add.dout", width: 8 }), /the probe "x"/);
  h1 = aroundComposition(h1, (t) => ops.addProbe(t, { name: "x", path: "u_add.dout", width: 8 }));
  const hd = mkdtempSync(join(tmpdir(), "quickuvm-e2e-h1-"));
  const hcfg = join(hd, "soc_top.quickuvm.yaml");
  writeFileSync(hcfg, h1);
  writeFileSync(
    join(hd, "adder.quickuvm.yaml"),
    ops.createAgent(
      ops.setDut(ops.newConfigText("adder"), {
        module: "adder",
        clock: null,
        reset: null,
        resetActiveLow: true,
        combinational: true,
      }),
      { name: "a", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "dout", width: 8 }] }
    )
  );
  const r = quickUvm(["generate", "-c", hcfg, "-o", join(hd, "tb")], hd);
  assert.notEqual(r.status, 0, "quick-uvm should have refused probes + subenvs (H1)");
  assert.match(
    `${r.stdout ?? ""}${r.stderr ?? ""}`,
    /subsystem bench/i,
    "it failed for a reason other than H1"
  );
  console.log("  ok    probe: H1 confirmed — probes + subenvs is refused by the generator");

  // a packaged bench has its probe monitor in a package (quick-uvm 1.10.0; up to
  // 1.9.0 nothing included it, and the gesture did not offer the coverage there)
  const pkDir = generate("soc_top", ops.setBenchField(withCov, "layout", "packaged"), ["soc_top_probe_monitor.svh"]);
  const pkg = listFiles(join(pkDir, "tb")).filter((f) => f.endsWith("_pkg.sv") && readFileSync(f, "utf8").includes('`include "soc_top_probe_monitor.svh"'));
  assert.equal(pkg.length, 1, "no package of the packaged bench includes the probe monitor");
  console.log("  ok    probe: coverage on a packaged bench — its package includes the monitor");

  // a composed BLOCK with probes: refused by 1.10.0 to 1.13.0, and `probedBlocks`
  // says so of the same benches and of no other; carried from 1.14.0 on, each block
  // with an interface of its own, tapped inside that block's DUT
  const carried = ops.composesProbes();
  const leaf = (n, probes) => {
    const t = ops.createAgent(
      ops.setDut(ops.newConfigText(n), { module: n, clock: null, reset: null, resetActiveLow: true, combinational: true }),
      { name: `${n}_a`, inputs: [{ name: "i", width: 1 }], outputs: [{ name: "o", width: 1 }] }
    );
    return probes ? ops.addProbe(t, { name: "st", path: "u.st", width: 1, coverage: probes === "coverage" }) : t;
  };
  let shell = ops.setDut(ops.newConfigText("pair"), { module: "pair", clock: null, reset: null, resetActiveLow: true, combinational: true });
  shell = ops.createSubenvs(shell, [
    { name: "u_p", config: "p.quickuvm.yaml", params: {} },
    { name: "u_q", config: "q.quickuvm.yaml", params: {} },
  ]);
  for (const probes of [null, "plain", "coverage"]) {
    const ws = mkdtempSync(join(tmpdir(), "quickuvm-e2e-blockprobe-"));
    const p = leaf("p", probes);
    writeFileSync(join(ws, "pair.quickuvm.yaml"), shell);
    writeFileSync(join(ws, "p.quickuvm.yaml"), p);
    writeFileSync(join(ws, "q.quickuvm.yaml"), leaf("q", null));
    const run = quickUvm(["generate", "-c", join(ws, "pair.quickuvm.yaml"), "-o", join(ws, "tb")], ws);
    const said = `${run.stdout ?? ""}${run.stderr ?? ""}`;
    const rule = ops.probedBlocks(ops.parseQuvm(shell), { u_p: ops.parseQuvm(p) });
    assert.deepEqual(rule.map((b) => b.block), probes && !carried ? ["u_p"] : [], String(probes));
    assert.equal(run.status !== 0, rule.length > 0, `${probes}: ${said.slice(-600)}`);
    if (carried) {
      const tb = readFileSync(join(ws, "tb", "tb_top.sv"), "utf8");
      assert.equal(/assign u_p_probes\.st = u_p_dut\.u\.st;/.test(tb), !!probes, `${probes}: the tap`);
      assert.equal(/uvm_config_db#\(virtual p_probe_if\)::set\(\s*null, "[^"]*u_p[^"]*"/.test(tb), !!probes, `${probes}: for the block's components`);
      assert.equal(/^p_probe_if\.sv$/m.test(readFileSync(join(ws, "tb", "run.f"), "utf8")), !!probes, `${probes}: compiled`);
      assert.equal(existsSync(join(ws, "tb", "p_probe_monitor.svh")), probes === "coverage");
    } else if (probes) {
      assert.match(said, /block 'p' declares whitebox `probes` \('st'\)/);
      assert.ok(!existsSync(join(ws, "tb")), "a refused generation wrote something");
    }
  }
  console.log(`  ok    probe: a composed block with probes is ${carried ? "carried into the subsystem's bench" : "refused, and `probedBlocks` says so"} (none, plain, with coverage)`);
}

// --- scenario 6: DERIVED COMPOSITION (slice 3) — the inter-block connections
// written by `addConnections` (equivalent of the derivation from the parent
// view's nets) reach the physical `assign` in tb_top. The DESTINATION block has
// a PASSIVE agent (quick-uvm constraint probed empirically: a `to` with an active agent
// would be refused).
{
  const producer = `project: {name: producer}
dut: {name: producer, clock: clk, reset: "", combinational: true}
agents:
  - name: prod_agent
    interface: prod_if
    sequence_item: prod_item
    ports:
      inputs: [{name: pin, width: 8}]
      outputs: [{name: dout, width: 8, randomize: false}]
`;
  const consumer = `project: {name: consumer}
dut: {name: consumer, clock: clk, reset: "", combinational: true}
agents:
  - name: cons_agent
    interface: cons_if
    sequence_item: cons_item
    active: false
    ports:
      inputs: [{name: din, width: 8}]
      outputs: [{name: cout, width: 8, randomize: false}]
`;
  // the top, built through the real MUTATIONS: setDut + createSubenvs + addConnections
  let top = ops.setDut(ops.newConfigText("sys_top"), {
    module: "sys_top", clock: "clk", reset: null,
    resetActiveLow: false, combinational: true,
  });
  top = ops.createSubenvs(top, [
    { name: "p1", config: "producer.quickuvm.yaml", params: {} },
    { name: "c1", config: "consumer.quickuvm.yaml", params: {} },
  ]);
  top = ops.addConnections(top, [{ from: "p1.dout", to: "c1.din" }]);

  const dir = generate("sys_top", top, ["tb_top.sv"], {
    "producer.quickuvm.yaml": producer,
    "consumer.quickuvm.yaml": consumer,
  });
  const tb = readFileSync(
    listFiles(join(dir, "tb")).find((f) => basename(f) === "tb_top.sv"),
    "utf8"
  );
  // the physical inter-block wire: `assign <dst>_<if>_inst.din = <src>_<if>_inst.dout;`
  assert.ok(
    /assign\s+c1_\w*if\w*_inst\.din\s*=\s*p1_\w*if\w*_inst\.dout\s*;/.test(tb),
    `the inter-block connection is missing from tb_top:\n${tb.split("\n").filter((l) => /assign|probe|connect/i.test(l)).join("\n")}`
  );
  console.log("  ok    composition: connections -> `assign c1...din = p1...dout` in tb_top");

  // the passivity constraint: an ACTIVE destination agent is refused by
  // quick-uvm, and `setAgentActive(false)` (the flip from wireConnections)
  // repairs it — proof that the gesture produces a bench that actually generates.
  const consumerActive = `project: {name: consumer}
dut: {name: consumer, clock: clk, reset: "", combinational: true}
agents:
  - name: cons_agent
    interface: cons_if
    sequence_item: cons_item
    ports:
      inputs: [{name: din, width: 8}]
      outputs: [{name: cout, width: 8, randomize: false}]
`;
  const active = quickUvmComposed(top, producer, consumerActive);
  assert.notEqual(active.status, 0, "an ACTIVE destination agent should have been refused");
  assert.match(active.out, /passive|active/i, "it failed for a reason other than passivity");
  // the flip: setAgentActive makes cons_agent passive -> generates cleanly
  const consumerFixed = ops.setAgentActive(consumerActive, "cons_agent", false);
  assert.equal(ops.parseQuvm(consumerFixed).agents[0].active, false);
  const fixed = quickUvmComposed(top, producer, consumerFixed);
  assert.equal(fixed.status, 0, `the flip to passive did not repair the generation:\n${fixed.out.slice(-400)}`);
  console.log("  ok    composition: an active agent is refused, setAgentActive(passive) repairs the generation");

  // INVERTED LOCK (quick-uvm >= 1.0.0): the `subenvs` + own agents hybrid is
  // LEGAL — boundary agents (H2). The old test just did its job (it
  // caught the re-permitting), the "hybrid" diagnostic was removed from ConfigService;
  // now the lock guards the INVERSE meaning: if the generator re-forbade it,
  // the compose-with-agents-at-top gesture would die silently.
  const hybridTop = ops.createAgent(top, {
    name: "topcmd", inputs: [{ name: "z", width: 8 }], outputs: [],
  });
  const hyb = quickUvmComposed(hybridTop, producer, consumerFixed);
  assert.equal(hyb.status, 0,
    `the hybrid (boundary agents, H2) should generate cleanly:\n${hyb.out.slice(-400)}`);
  console.log("  ok    composition: the hybrid (subenvs + boundary agents) is ACCEPTED by the generator (1.0)");

  // deleting the connection: the wire disappears, the rest is generated cleanly
  const noConn = ops.removeConnection(top, "p1.dout", "c1.din");
  assert.equal(ops.parseQuvm(noConn).connections, undefined);
  const d2 = generate("sys_top", noConn, ["tb_top.sv"], {
    "producer.quickuvm.yaml": producer,
    "consumer.quickuvm.yaml": consumer,
  });
  const tb2 = readFileSync(
    listFiles(join(d2, "tb")).find((f) => basename(f) === "tb_top.sv"),
    "utf8"
  );
  assert.ok(!/assign\s+c1_\w*inst\.din/.test(tb2), "the wire was left behind after removeConnection");
  console.log("  ok    composition: removeConnection -> the wire disappears from tb_top");
}

// --- scenario 5 (docs/07 P1): the AGENT INSPECTOR writes a config quick-uvm ACCEPTS.
// The inspector's enable/disable matrix and `setAgentField`'s cascades encode
// QuickUVM's responder coupling rules; unit tests prove the YAML shape, only the
// generator proves the rules were read right. Each step here is one inspector gesture.
{
  const base = () => {
    let t = ops.setDut(ops.newConfigText("rsp_dut"), {
      module: "rsp_dut", clock: "clk", reset: "rst_n",
      resetActiveLow: true, combinational: false,
    });
    return ops.createAgent(t, {
      name: "rd",
      // inputs = what the agent DRIVES (the response), outputs = what it SAMPLES
      inputs: [{ name: "rvalid", width: 1 }, { name: "rdata", width: 32 }],
      outputs: [
        { name: "arvalid", width: 1 },
        { name: "arready", width: 1 },
        { name: "arid", width: 4 },
      ],
    });
  };

  // (a) initiator -> responder + request_valid + request_ready: accepted
  let t = base();
  t = ops.setAgentField(t, "rd", "mode", "responder");
  t = ops.setAgentField(t, "rd", "request_valid", "arvalid");
  t = ops.setAgentField(t, "rd", "request_ready", "arready");
  generate("rsp_on_request", t, ["rd_driver.svh", "tb_top.sv"]);

  // (b) ... -> pipelined + reorder_by + reorder_policy: accepted
  let pipe = ops.setAgentField(t, "rd", "respond", "pipelined");
  pipe = ops.setAgentField(pipe, "rd", "reorder_by", "arid");
  pipe = ops.setAgentField(pipe, "rd", "reorder_policy", "round_robin");
  generate("rsp_pipelined", pipe, ["rd_driver.svh"]);

  // (c) proactive hybrid on on_request: accepted
  const hybrid = ops.setAgentField(t, "rd", "proactive", true);
  generate("rsp_hybrid", hybrid, ["rd_driver.svh"]);

  // (d) THE CASCADE IS LOAD-BEARING. Going back to `mode: initiator` must drop every
  // responder-only key. Mutation proof: the SAME config with the keys left behind is
  // REFUSED by quick-uvm — so the cascade is what keeps the inspector honest.
  const backToInit = ops.setAgentField(pipe, "rd", "mode", "initiator");
  const cfgInit = ops.parseQuvm(backToInit).agents[0];
  for (const k of ["respond", "request_valid", "request_ready", "reorder_by", "reorder_policy"]) {
    assert.equal(k in cfgInit, false, `${k} survived the cascade`);
  }
  generate("rsp_back_to_initiator", backToInit, ["rd_driver.svh"]);

  const leftover = backToInit.replace(
    /(\n(\s+))interface: rd_if/,
    "$1interface: rd_if$1request_valid: arvalid"
  );
  assert.notEqual(leftover, backToInit, "the mutation did not apply");
  const dir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-leftover-"));
  writeFileSync(join(dir, "m.quickuvm.yaml"), leftover);
  const bad = quickUvm(["generate", "-c", join(dir, "m.quickuvm.yaml"), "-o", join(dir, "tb")], dir);
  assert.notEqual(bad.status, 0, "quick-uvm should have refused request_valid on an initiator");
  assert.match(
    (bad.stdout ?? "") + (bad.stderr ?? ""),
    /request_valid.*only valid with/s,
    "it failed for a reason other than the responder coupling"
  );
  console.log("  ok    agent inspector: the mode->initiator cascade is load-bearing (without it: REFUSED)");
}

// --- scenario 6 (docs/07 P2): the BENCH SETTINGS panel writes configs quick-uvm
// ACCEPTS. `register_model:` and `regress:` are presence-switched blocks, so the
// gestures here are add / edit-fields / remove, exactly as the panel emits them.
{
  const ral = `package cfg_ral_pkg;
  import uvm_pkg::*;
  \`include "uvm_macros.svh"
  class cfg_reg_block extends uvm_reg_block;
    \`uvm_object_utils(cfg_reg_block)
    function new(string name = "cfg_reg_block"); super.new(name, UVM_NO_COVERAGE); endfunction
    virtual function void build();
      default_map = create_map("default_map", 0, 4, UVM_LITTLE_ENDIAN);
      lock_model();
    endfunction
  endclass
endpackage
`;

  let t = ops.setDut(ops.newConfigText("cfg"), {
    module: "cfg", clock: "clk", reset: "rst_n",
    resetActiveLow: true, combinational: false,
  });
  t = ops.createAgent(t, {
    name: "host",
    inputs: [{ name: "addr", width: 8 }, { name: "wdata", width: 32 }, { name: "wr", width: 1 }],
    outputs: [{ name: "rdata", width: 32 }],
  });

  // (a) add register model + the fields the panel edits (CSR suites, coverage, backdoor)
  let ralCfg = ops.addRegisterModel(t, {
    package: "cfg_ral_pkg", block: "cfg_reg_block", bus_agent: "host",
  });
  ralCfg = ops.setRegisterModelField(ralCfg, "csr_tests", ["hw_reset", "rw"]);
  ralCfg = ops.setRegisterModelField(ralCfg, "coverage", true);
  ralCfg = ops.setRegisterModelField(ralCfg, "backdoor_root", "tb_top.dut_inst");
  generate("ral_bench", ralCfg, ["reg_adapter.svh", "cfg_reg_test.svh", "tb_top.sv"],
    { "cfg_ral_pkg.sv": ral });

  // (b) removing it leaves a config that still generates (without the RAL files)
  const noRal = ops.removeRegisterModel(ralCfg);
  const dirNoRal = generate("ral_removed", noRal, ["tb_top.sv"]);
  assert.ok(
    !existsSync(join(dirNoRal, "tb", "reg_adapter.svh")),
    "the adapter survived the removal of register_model"
  );

  // (c) regress: presence generates the Makefile
  let rg = ops.addRegress(t);
  rg = ops.setRegressField(rg, "seeds", 4);
  generate("regress_bench", rg, ["Makefile", "tb_top.sv"]);

  // (d) THE SEEDS CASCADE IS LOAD-BEARING. QuickUVM refuses `tests[].seeds` without a
  // `regress:` block, so removing the block must strip them. Mutation proof: the same
  // config with the seeds left behind is REFUSED.
  const seeded = rg.replace(/(\n\s+)- \{ name: (\w+) \}/, "$1- { name: $2, seeds: 4 }");
  assert.notEqual(seeded, rg, "the fixture with tests[].seeds did not apply");
  generate("regress_seeded", seeded, ["Makefile"]);

  const cleaned = ops.removeRegress(seeded);
  assert.equal("seeds" in ops.parseQuvm(cleaned).tests[0], false, "seeds survived the cascade");
  generate("regress_removed", cleaned, ["tb_top.sv"]);

  const orphan = seeded.replace(/\nregress:[^\n]*\n/, "\n");
  assert.notEqual(orphan, seeded, "the mutation (regress removed, seeds left behind) did not apply");
  const dir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-orphan-"));
  writeFileSync(join(dir, "m.quickuvm.yaml"), orphan);
  const bad = quickUvm(["generate", "-c", join(dir, "m.quickuvm.yaml"), "-o", join(dir, "tb")], dir);
  assert.notEqual(bad.status, 0, "quick-uvm should have refused seeds without regress");
  assert.match(
    (bad.stdout ?? "") + (bad.stderr ?? ""),
    /seeds.*regress/s,
    "it failed for a reason other than seeds-without-regress"
  );
  console.log("  ok    bench settings: the removeRegress -> seeds cascade is load-bearing (without it: REFUSED)");
}

// --- scenario 7 (docs/07 P2b): the TESTS editor + BENCH IDENTITY form. The two
// interesting claims are empirical, so they are checked against the generator:
// `tests: []` is ACCEPTED but yields a bench with nothing to run, and the guarded
// layout/kind switches match what quick-uvm actually refuses.
{
  let t = ops.setDut(ops.newConfigText("bid"), {
    module: "bid", clock: "clk", reset: "rst_n",
    resetActiveLow: true, combinational: false,
  });
  t = ops.createAgent(t, {
    name: "a", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "dout", width: 8 }],
  });

  // (a) add + edit tests
  let many = ops.addTest(t, "smoke_test");
  many = ops.setTestField(many, "smoke_test", "num_items", 5);
  const dirMany = generate("tests_many", many, ["smoke_test.svh", "tb_top.sv"]);
  assert.ok(existsSync(join(dirMany, "tb", "bid_base_test.svh")));

  // (b) removing the LAST test drops the `tests:` key -> the bench falls back to the
  // runnable default test1. The alternative (`tests: []`) is ACCEPTED by quick-uvm but
  // generates only the base test — a bench with nothing to run. Both are generated
  // here, and the difference is asserted: it is why removeTest deletes the key.
  let last = many;
  for (const name of ops.parseQuvm(many).tests.map((x) => x.name)) {
    last = ops.removeTest(last, name);
  }
  assert.equal(ops.parseQuvm(last).tests, undefined, "the tests key should have been deleted");
  const dirDefault = generate("tests_key_removed", last, ["bid_base_test.svh"]);
  const testFiles = (dir) =>
    listFiles(join(dir, "tb"))
      .map((f) => basename(f))
      .filter((f) => f.endsWith(".svh") && /test/.test(f) && !/_base_test\.svh$/.test(f));
  const defaultTests = testFiles(dirDefault);
  assert.ok(defaultTests.length > 0, "the absence of tests: should have given test1");

  const emptyList = last.replace(/\n(dut:)/, "\ntests: []\n$1");
  assert.notEqual(emptyList, last, "the `tests: []` fixture did not apply");
  const dirEmpty = generate("tests_empty_list", emptyList, ["bid_base_test.svh"]);
  const emptyTests = testFiles(dirEmpty);
  assert.equal(emptyTests.length, 0,
    `\`tests: []\` should give ZERO runnable tests, it has: ${emptyTests}`);
  console.log("  ok    tests[]: absence => the default test1, `tests: []` => a bench with no runnable test");

  // (c) bench identity: top_name + packaged layout generate cleanly
  let ident = ops.setBenchField(t, "top_name", "my_top");
  ident = ops.setBenchField(ident, "auto_virtual_sequences", false);
  generate("bench_identity", ident, ["my_top.sv"]);

  // (d) THE GUARDS MATCH THE GENERATOR — checked in BOTH directions. `kindBlockers`
  // is what the panel uses to disable an option; if it disagreed with quick-uvm the
  // panel would either block a legal switch or wave through a config that fails.
  const tryGenerate = (yamlText) => {
    const dir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-guard-"));
    writeFileSync(join(dir, "m.quickuvm.yaml"), yamlText);
    const r = quickUvm(["generate", "-c", join(dir, "m.quickuvm.yaml"), "-o", join(dir, "tb")], dir);
    return { ok: r.status === 0, out: (r.stdout ?? "") + (r.stderr ?? "") };
  };

  // flat + vip: blocked by the guard AND refused by the generator, same reason
  const flatVip = ops.setBenchField(t, "kind", "vip");
  const flatWhy = guards.kindBlockers(ops.parseQuvm(flatVip), "vip");
  assert.ok(flatWhy.length, "kindBlockers should have blocked vip on the flat layout");
  const flatRun = tryGenerate(flatVip);
  assert.equal(flatRun.ok, false);
  assert.match(flatRun.out, /kind: vip.*layout: packaged/s);

  // packaged, but a DECLARED test list: still blocked — a vip drops bench-layer
  // sections, and the generator names exactly the same one
  const pkgVip = ops.setBenchField(flatVip, "layout", "packaged");
  const pkgWhy = guards.kindBlockers(ops.parseQuvm(pkgVip), "vip");
  assert.ok(pkgWhy.some((w) => w.includes("tests")), `the guard did not name tests: ${pkgWhy}`);
  const pkgRun = tryGenerate(pkgVip);
  assert.equal(pkgRun.ok, false);
  assert.match(pkgRun.out, /would be silently dropped.*tests/s);

  // drop the declared test and it becomes a legal VIP: the guard clears AND it builds
  let cleanVip = pkgVip;
  for (const name of ops.parseQuvm(pkgVip).tests.map((x) => x.name)) {
    cleanVip = ops.removeTest(cleanVip, name);
  }
  assert.deepEqual(guards.kindBlockers(ops.parseQuvm(cleanVip), "vip"), []);
  generate("bench_vip", cleanVip, ["a_agent.svh"]);

  // the layout guard, same agreement: subenvs pin it to packaged
  assert.deepEqual(guards.layoutBlockers(ops.parseQuvm(t), "flat"), []);
  assert.ok(guards.layoutBlockers(ops.parseQuvm(cleanVip), "flat").length,
    "layoutBlockers should have blocked flat under kind: vip");
  console.log("  ok    bench identity: the kind/layout guard matches the real refusal");
}

// --- scenario 8 (docs/07 P3a): scoreboard DEPTH — the windowed N:1 check and the
// predictor language, both nested mappings the inspector now edits.
{
  let t = ops.setDut(ops.newConfigText("win"), {
    module: "win", clock: "clk", reset: "rst_n",
    resetActiveLow: true, combinational: false,
  });
  t = ops.createAgent(t, {
    name: "es",
    inputs: [{ name: "din", width: 8 }],
    outputs: [{ name: "sample", width: 8 }, { name: "done", width: 1 }],
  });
  t = ops.addScoreboard(t, { name: "sbd", source: "es" });

  // (a) window: boundary + length, single-stream
  let win = ops.setScoreboardField(t, "sbd", "window.boundary", "done");
  win = ops.setScoreboardField(win, "sbd", "window.length", 64);
  generate("sb_window", win, ["win_scoreboard.svh", "tb_top.sv"]);

  // (b) predictor language: `c` also emits the DPI-C bridge + stub
  const cModel = ops.setScoreboardField(t, "sbd", "reference_model.language", "c");
  const dirC = generate("sb_ref_c", cModel, ["win_reference_model.c"]);
  assert.ok(
    listFiles(join(dirC, "tb")).some((f) => basename(f).endsWith(".c")),
    "the `c` language should have emitted a .c stub"
  );

  // (c) THE SINGLE-STREAM COUPLING IS LOAD-BEARING. Adding a monitor drops the window
  // (the op cascades); the same config with the window left behind is REFUSED.
  const withObs = ops.createAgent(win, {
    name: "obs", inputs: [], outputs: [{ name: "dout", width: 8 }],
  });
  const twoStream = ops.setScoreboardField(withObs, "sbd", "monitor", "obs");
  assert.equal("window" in ops.parseQuvm(twoStream).analysis.scoreboards[0], false,
    "window survived the addition of the monitor");
  generate("sb_two_stream", twoStream, ["win_scoreboard.svh"]);

  const leftover = twoStream.replace(
    /(\n\s+)- \{ ?name: sbd/,
    "$1- { window: { boundary: done, length: 64 }, name: sbd"
  );
  assert.notEqual(leftover, twoStream, "the mutation (window + monitor) did not apply");
  const dir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-window-"));
  writeFileSync(join(dir, "m.quickuvm.yaml"), leftover);
  const bad = quickUvm(["generate", "-c", join(dir, "m.quickuvm.yaml"), "-o", join(dir, "tb")], dir);
  assert.notEqual(bad.status, 0, "quick-uvm should have refused window + monitor");
  assert.match(
    (bad.stdout ?? "") + (bad.stderr ?? ""),
    /window requires a SINGLE-stream/s,
    "it failed for a reason other than window-on-two-streams"
  );
  console.log("  ok    scoreboard: the window<->monitor cascade is load-bearing (without it: REFUSED)");
}

// --- scenario 9 (docs/07 P3b): RICH functional coverage. The editor upgrades a bare
// `coverage: [cmd]` routing entry into a covergroup model; every gesture below is
// one of its actions, and the generated covergroup is inspected (not just exit 0).
{
  let t = ops.setDut(ops.newConfigText("cov"), {
    module: "cov", clock: "clk", reset: "rst_n",
    resetActiveLow: true, combinational: false,
  });
  t = ops.createAgent(t, {
    name: "cmd",
    inputs: [{ name: "din", width: 8 }, { name: "wr", width: 1 }],
    outputs: [{ name: "dout", width: 8 }],
  });
  t = ops.addCoverage(t, "cmd");

  // bare entry: routing only, no covergroup content
  const dirBare = generate("cov_bare", t, ["cmd_cov.svh"]);
  const bareCov = readFileSync(
    listFiles(join(dirBare, "tb")).find((f) => basename(f) === "cmd_cov.svh"), "utf8"
  );
  assert.ok(!/\bbins\s+low\b/.test(bareCov), "the bare entry should have no named bins");

  // upgrade + author: coverpoints, bins in all three forms, a cross, a goal
  let rich = ops.upgradeCoverage(t, "cmd", "din");
  rich = ops.addCoverpoint(rich, "cmd", "wr");
  rich = ops.setCoverageBin(rich, "cmd", "din", "low", { range: [0, 7] });
  rich = ops.setCoverageBin(rich, "cmd", "din", "max", { value: 255 });
  rich = ops.setCoverageBin(rich, "cmd", "wr", "both", { values: [0, 1] });
  rich = ops.addCross(rich, "cmd", ["din", "wr"]);
  rich = ops.setCoverageGoal(rich, "cmd", 90);
  const dirRich = generate("cov_rich", rich, ["cmd_cov.svh"]);
  const richCov = readFileSync(
    listFiles(join(dirRich, "tb")).find((f) => basename(f) === "cmd_cov.svh"), "utf8"
  );
  // the authored content really reaches the covergroup
  for (const needle of ["low", "max", "both", "[0:7]", "255", "cross", "goal"]) {
    assert.ok(richCov.includes(needle), `the covergroup does not contain "${needle}":\n${richCov}`);
  }
  console.log("  ok    rich coverage: bins/cross/goal reach the generated covergroup");

  // THE PRUNING CASCADE IS LOAD-BEARING. Removing a coverpoint must remove the
  // crosses over it — QuickUVM refuses a cross naming an undeclared coverpoint.
  const pruned = ops.removeCoverpoint(rich, "cmd", "wr");
  assert.equal("crosses" in ops.parseQuvm(pruned).analysis.coverage[0], false);
  generate("cov_pruned", pruned, ["cmd_cov.svh"]);

  // the mutation uses the real op, which does NOT validate: a cross over `wr`, which
  // is no longer a declared coverpoint — precisely what the cascade prevents
  const orphanCross = ops.addCross(pruned, "cmd", ["din", "wr"]);
  assert.notEqual(orphanCross, pruned, "the mutation (orphan cross) did not apply");
  const dir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-cross-"));
  writeFileSync(join(dir, "m.quickuvm.yaml"), orphanCross);
  const bad = quickUvm(["generate", "-c", join(dir, "m.quickuvm.yaml"), "-o", join(dir, "tb")], dir);
  assert.notEqual(bad.status, 0, "quick-uvm should have refused a cross to an undeclared field");
  assert.match(
    (bad.stdout ?? "") + (bad.stderr ?? ""),
    /cross references.*not a declared coverpoint/s,
    "it failed for a reason other than the orphan cross"
  );
  console.log("  ok    rich coverage: the coverpoint->cross cascade is load-bearing (without it: REFUSED)");

  // downgrade: back to routing only, and the bench still generates
  const bare = ops.downgradeCoverage(rich, "cmd");
  assert.deepEqual(ops.parseQuvm(bare).analysis.coverage, ["cmd"]);
  generate("cov_downgraded", bare, ["cmd_cov.svh"]);
}

// --- scenario 10 (docs/07 P4): MULTI-CLOCK domains. The editor converts the single
// `clock:` mapping into a domain list and assigns an agent to a second domain; the
// generator is the judge of whether the list mode really wired up.
{
  let t = ops.setDut(ops.newConfigText("mc"), {
    module: "mc", clock: "clk", reset: "rst_n",
    resetActiveLow: true, combinational: false,
  });
  t = ops.createAgent(t, {
    name: "core", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "dout", width: 8 }],
  });
  t = ops.createAgent(t, {
    name: "spi", inputs: [{ name: "mosi", width: 1 }], outputs: [{ name: "miso", width: 1 }],
  });

  // add a second domain (mapping -> list) sourced by the DUT (SPI sck), assign the
  // spi agent to it
  let mc = ops.addClockDomain(t, "sck");
  mc = ops.setClockDomainField(mc, "sck", "period", 40);
  mc = ops.setClockDomainField(mc, "sck", "source", "dut");
  mc = ops.setAgentField(mc, "spi", "clock", "sck");
  assert.ok(Array.isArray(ops.parseQuvm(mc).clock), "clock should have been a list");
  const dirMc = generate("multiclock", mc, ["clkgen.sv", "tb_top.sv"]);
  // the second domain reached the top: a DUT-sourced clock is a sampled net there
  // (source: dut => the TB does not generate it, so it is NOT in clkgen)
  const top = readFileSync(
    listFiles(join(dirMc, "tb")).find((f) => basename(f) === "tb_top.sv"), "utf8"
  );
  assert.ok(/\bsck\b/.test(top), `tb_top.sv does not contain the sck domain:\n${top}`);
  assert.match(top, /OBSERVED: the DUT drives this clock/,
    "the source: dut domain should have been an observed clock");
  console.log("  ok    multi-clock: the second domain (source: dut) reaches tb_top");

  // THE DOMAIN-USE CASCADE IS LOAD-BEARING. An agent samples `sck`; QuickUVM refuses
  // an agent clock naming an undeclared domain, so removing `sck` is blocked. Mutation
  // proof: the config with `sck` deleted but the agent still on it is REFUSED.
  assert.throws(() => ops.removeClockDomain(mc, "sck"), /is used by/);
  // build the illegal config by hand (drop the domain, keep the agent binding)
  const orphan = ops.parseQuvm(mc);
  orphan.clock = orphan.clock.filter((d) => d.name !== "sck");
  const dir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-mc-"));
  // re-serialize via a targeted text edit: remove the `{ name: sck, ... }` entry
  const orphanText = mc.replace(/\n\s+- \{ name: sck[^}]*\}/, "");
  assert.notEqual(orphanText, mc, "the mutation (sck domain removed) did not apply");
  writeFileSync(join(dir, "m.quickuvm.yaml"), orphanText);
  const bad = quickUvm(["generate", "-c", join(dir, "m.quickuvm.yaml"), "-o", join(dir, "tb")], dir);
  assert.notEqual(bad.status, 0, "quick-uvm should have refused the agent on a nonexistent domain");
  console.log("  ok    multi-clock: the domain-use cascade is load-bearing (without it: REFUSED)");

  // collapse a 1-element list back to a single mapping — still generates
  let one = ops.addClockDomain(t, "aux"); // core stays on the implicit first
  one = ops.removeClockDomain(one, "aux");
  one = ops.collapseClocks(one);
  assert.equal(Array.isArray(ops.parseQuvm(one).clock), false);
  generate("clock_collapsed", one, ["clkgen.sv"]);
}

// --- scenario 11 (docs/07 P4b): MULTI-RESET domains. Resets carry two invariants
// clocks do not — under a LIST `dut.reset` names a declared DOMAIN, and a domain's
// `clock:` gate must name a declared clock — so the generator is the judge again.
{
  let t = ops.setDut(ops.newConfigText("mr"), {
    module: "mr", clock: "clk", reset: "rst_n",
    resetActiveLow: true, combinational: false,
  });
  t = ops.createAgent(t, {
    name: "core", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "dout", width: 8 }],
  });
  t = ops.createAgent(t, {
    name: "wr", inputs: [{ name: "wdat", width: 8 }], outputs: [] });

  // two reset domains, the second gating the `wr` agent and clocked by a second clock
  let mr = ops.addClockDomain(t, "wclk");
  mr = ops.addResetDomain(mr, "wrst_n");
  mr = ops.setResetDomainField(mr, "wrst_n", "clock", "wclk");
  mr = ops.setAgentField(mr, "wr", "clock", "wclk");
  mr = ops.setAgentField(mr, "wr", "reset", "wrst_n");
  const cfgMr = ops.parseQuvm(mr);
  assert.deepEqual(cfgMr.reset.map((d) => d.name), ["rst_n", "wrst_n"]);
  assert.equal(cfgMr.dut.reset, "rst_n", "dut.reset must name a declared domain");
  generate("multireset", mr, ["tb_top.sv", "clkgen.sv"]);
  console.log("  ok    multi-reset: two domains + the clock gate generate cleanly");

  // THE RENAME CASCADE IS LOAD-BEARING. `dut.reset` and every agent gated by a domain
  // must name a DECLARED domain, so a rename has to carry them along.
  const renamed = ops.setResetDomainField(mr, "wrst_n", "name", "wr_rst_n");
  assert.equal(ops.parseQuvm(renamed).agents[1].reset, "wr_rst_n");
  generate("multireset_renamed", renamed, ["tb_top.sv"]);

  // mutation: rename the domain WITHOUT carrying the agent binding -> REFUSED
  const orphan = mr.replace(/\{ name: wrst_n([^}]*)\}/, "{ name: wr_rst_n$1}");
  assert.notEqual(orphan, mr, "the mutation (a rename without the cascade) did not apply");
  const dir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-mr-"));
  writeFileSync(join(dir, "m.quickuvm.yaml"), orphan);
  const bad = quickUvm(["generate", "-c", join(dir, "m.quickuvm.yaml"), "-o", join(dir, "tb")], dir);
  assert.notEqual(bad.status, 0, "quick-uvm should have refused the unknown reset");
  assert.match(
    (bad.stdout ?? "") + (bad.stderr ?? ""),
    /not a declared reset|dut\.reset/s,
    "it failed for a reason other than the undeclared reset domain"
  );
  console.log("  ok    multi-reset: the rename cascade is load-bearing (without it: REFUSED)");

  // collapse back: dut.reset becomes a PORT name again and agent `reset:` disappears.
  // The domain is in use, so it must be unbound first — the op refuses otherwise,
  // which is the guard doing its job.
  assert.throws(() => ops.removeResetDomain(renamed, "wr_rst_n"), /is used by/);
  let one = ops.setAgentField(renamed, "wr", "reset", "");
  one = ops.removeResetDomain(one, "wr_rst_n");
  one = ops.collapseResets(one);
  assert.equal(Array.isArray(ops.parseQuvm(one).reset), false);
  assert.equal(ops.parseQuvm(one).dut.reset, "rst_n");
  generate("reset_collapsed", one, ["tb_top.sv"]);
}

// --- scenario 12 (docs/07 P4c): PORT DEPTH — the open-drain pair and the symbolic
// enum. An I2C-style bidirectional line is the real case: QuickUVM refuses open drain
// without a pullup, because the line floats to X the moment every driver releases.
{
  let t = ops.setDut(ops.newConfigText("i2c"), {
    module: "i2c", clock: "clk", reset: "rst_n",
    resetActiveLow: true, combinational: false,
  });
  t = ops.createAgent(t, {
    name: "bus",
    inputs: [{ name: "op", width: 2 }],
    outputs: [],
    inouts: [{ name: "sda", width: 1 }],
  });

  // open drain pulls the pullup along, and a symbolic enum on a driven field
  let od = ops.setAgentPortField(t, "bus", "sda", "open_drain", true);
  od = ops.setAgentPortField(od, "bus", "op", "enum", { READ: 0, WRITE: 1, STOP: 2 });
  od = ops.setAgentPortField(od, "bus", "op", "constraint", "op != 3");
  const cfgOd = ops.parseQuvm(od).agents[0].ports;
  assert.equal(cfgOd.inouts[0].open_drain, true);
  assert.equal(cfgOd.inouts[0].pullup, true);
  const dirOd = generate("port_depth", od, ["bus_if.sv", "bus_seq_item.svh"]);

  // the open-drain resolution and the TB's OWN enum really reach the generated code
  const iface = readFileSync(
    listFiles(join(dirOd, "tb")).find((f) => basename(f) === "bus_if.sv"), "utf8"
  );
  assert.match(iface, /1'bz/, `the interface has no open-drain resolution:\n${iface}`);
  const item = readFileSync(
    listFiles(join(dirOd, "tb")).find((f) => basename(f) === "bus_seq_item.svh"), "utf8"
  );
  for (const needle of ["READ", "WRITE", "STOP"]) {
    assert.ok(item.includes(needle), `the enum did not reach the seq_item: ${needle}`);
  }
  console.log("  ok    port depth: open-drain (1'bz) + the symbolic enum reach the code");

  // THE PULLUP PAIRING IS LOAD-BEARING. Mutation: the same config with the pullup
  // stripped is REFUSED — the op refuses it at the source for the same reason.
  assert.throws(() => ops.setAgentPortField(od, "bus", "sda", "pullup", false), /floats to X/);
  const noPullup = od.replace(/, pullup: true/, "");
  assert.notEqual(noPullup, od, "the mutation (pullup stripped) did not apply");
  const dir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-od-"));
  writeFileSync(join(dir, "m.quickuvm.yaml"), noPullup);
  const bad = quickUvm(["generate", "-c", join(dir, "m.quickuvm.yaml"), "-o", join(dir, "tb")], dir);
  assert.notEqual(bad.status, 0, "quick-uvm should have refused open-drain without a pullup");
  assert.match(
    (bad.stdout ?? "") + (bad.stderr ?? ""),
    /needs `pullup: true`|floats to X/s,
    "it failed for a reason other than open-drain-without-pullup"
  );
  console.log("  ok    port depth: the open_drain/pullup pair is load-bearing (without it: REFUSED)");
}

// --- scenario 13 (docs/07 P3c): CROSS-BLOCK scoreboards. A scoreboard whose
// endpoints are `<subenv>.<agent>` compares two COMPOSED children — the endpoint list
// cannot come from the top config alone, so the host reads the children.
{
  // composed blocks share ONE namespace, so the agent names must be unique ACROSS
  // the children (quick-uvm: "agent name 'io' collides with another block")
  const child = (name, agent) => {
    let c = ops.setDut(ops.newConfigText(name), {
      module: name, clock: "clk", reset: "rst_n",
      resetActiveLow: true, combinational: false,
    });
    return ops.createAgent(c, {
      name: agent,
      inputs: [{ name: "din", width: 8 }],
      outputs: [{ name: "dout", width: 8 }],
    });
  };
  const producer = child("producer", "prod_io");
  // the consumer's agent must be PASSIVE: its input is driven by the wire, not by
  // its own driver (the H1 rule the compose flow also enforces)
  const consumer = ops.setAgentActive(child("consumer", "cons_io"), "cons_io", false);

  let top = ops.setDut(ops.newConfigText("sys"), {
    module: "sys", clock: "clk", reset: "rst_n",
    resetActiveLow: true, combinational: true,
  });
  top = ops.createSubenvs(top, [
    { name: "p1", config: "producer.quickuvm.yaml", params: {} },
    { name: "c1", config: "consumer.quickuvm.yaml", params: {} },
  ]);
  top = ops.addConnections(top, [{ from: "p1.dout", to: "c1.din" }]);

  // the CROSS-BLOCK scoreboard: both endpoints are qualified `<subenv>.<agent>`
  const xsb = ops.addScoreboard(top, { name: "xsb", source: "p1.prod_io", monitor: "c1.cons_io" });
  const entry = ops.parseQuvm(xsb).analysis.scoreboards[0];
  assert.equal(entry.source, "p1.prod_io");
  assert.equal(entry.monitor, "c1.cons_io");
  generate("cross_block_sb", xsb, ["tb_top.sv"], {
    "producer.quickuvm.yaml": producer,
    "consumer.quickuvm.yaml": consumer,
  });
  console.log("  ok    cross-block scoreboard: `<subenv>.<agent>` endpoints generate cleanly");

  // the endpoint list the picker offers must match what the generator accepts: an
  // endpoint naming an agent the child does NOT declare is REFUSED
  const bogus = ops.addScoreboard(top, { name: "bad", source: "p1.nope", monitor: "c1.cons_io" });
  const dir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-xsb-"));
  writeFileSync(join(dir, "sys.quickuvm.yaml"), bogus);
  writeFileSync(join(dir, "producer.quickuvm.yaml"), producer);
  writeFileSync(join(dir, "consumer.quickuvm.yaml"), consumer);
  const bad = quickUvm(["generate", "-c", join(dir, "sys.quickuvm.yaml"), "-o", join(dir, "tb")], dir);
  assert.notEqual(bad.status, 0, "quick-uvm should have refused a nonexistent endpoint");
  console.log("  ok    cross-block scoreboard: an undeclared endpoint is REFUSED (the list is anchored)");
}

// --- scenario 14 (docs/07 P5): COMPOSITION & VIP. A VIP is generated first, then a
// bench consumes one of its agents BY REFERENCE — the agent's source is never
// regenerated, the VIP's package filelist is chained instead.
{
  // 1. the VIP: packaged layout, kind: vip, no bench-layer sections
  let vip = ops.setDut(ops.newConfigText("iovip"), {
    module: "iovip", clock: "clk", reset: "rst_n",
    resetActiveLow: true, combinational: false,
  });
  vip = ops.createAgent(vip, {
    name: "io", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "dout", width: 8 }],
  });
  vip = ops.setBenchField(vip, "layout", "packaged");
  vip = ops.setBenchField(vip, "kind", "vip");
  for (const tname of ops.parseQuvm(vip).tests.map((x) => x.name)) {
    vip = ops.removeTest(vip, tname); // a declared test list is fenced on a vip
  }
  const vipDir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-vip-"));
  writeFileSync(join(vipDir, "iovip.quickuvm.yaml"), vip);
  const rv = quickUvm(["generate", "-c", join(vipDir, "iovip.quickuvm.yaml"), "-o", join(vipDir, "gen")], vipDir);
  assert.equal(rv.status, 0, `the VIP's generation failed:\n${(rv.stdout ?? "") + (rv.stderr ?? "")}`);
  const manifest = listFiles(join(vipDir, "gen")).find((f) => f.endsWith(".qvip"));
  assert.ok(manifest, "the VIP did not emit a .qvip manifest");
  console.log("  ok    VIP: kind: vip emits the .qvip manifest");

  // 2. the consuming bench: `{name, from_vip}` with the path RELATIVE to the config
  let bench = ops.setDut(ops.newConfigText("user"), {
    module: "user", clock: "clk", reset: "rst_n",
    resetActiveLow: true, combinational: false,
  });
  // addVipAgent also switches the bench to `layout: packaged` — consuming by
  // reference requires it, and quick-uvm refuses otherwise
  bench = ops.addVipAgent(bench, "io", "vip/gen/" + basename(manifest));
  assert.equal(ops.parseQuvm(bench).layout, "packaged");
  const benchDir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-vipuser-"));
  cpSync(vipDir, join(benchDir, "vip"), { recursive: true });
  writeFileSync(join(benchDir, "user.quickuvm.yaml"), bench);
  const rb = quickUvm(["generate", "-c", join(benchDir, "user.quickuvm.yaml"), "-o", join(benchDir, "tb")], benchDir);
  assert.equal(rb.status, 0, `the consuming bench failed:\n${(rb.stdout ?? "") + (rb.stderr ?? "")}`);

  // the referenced agent's SOURCE is not regenerated — only the wiring is
  const emitted = listFiles(join(benchDir, "tb")).map((f) => basename(f));
  assert.ok(!emitted.includes("io_driver.svh"),
    `the referenced agent's source should have been SKIPPED, but it was generated: ${emitted}`);
  assert.ok(emitted.includes("tb_top.sv"), "the consuming bench did not generate a top");
  console.log("  ok    VIP: consumption by reference (the agent's source is NOT regenerated)");

  // a reference entry carries ONLY name + from_vip — anything else is refused
  const bloated = bench.replace(/\{ name: io, from_vip: ([^}]*)\}/, "{ name: io, from_vip: $1, active: false }");
  assert.notEqual(bloated, bench, "the mutation (an extra key on the reference) did not apply");
  writeFileSync(join(benchDir, "bad.quickuvm.yaml"), bloated);
  const bad = quickUvm(["generate", "-c", join(benchDir, "bad.quickuvm.yaml"), "-o", join(benchDir, "tb2")], benchDir);
  assert.notEqual(bad.status, 0, "quick-uvm should have refused a reference with extra keys");
  assert.match(
    (bad.stdout ?? "") + (bad.stderr ?? ""),
    /reference entry carries only/s,
    "it failed for a reason other than the enriched reference"
  );
  console.log("  ok    VIP: a reference carries ONLY name + from_vip (anything else: REFUSED)");
}

// --- scenario 15 (Nov 2026): THE TUTORIAL BENCH, gesture by gesture
// (docs/tutorial-yapp-buffer.md) — and the reset wiring that was broken in it.
{
  const tutorial = () => {
    let t = ops.setDut(ops.newConfigText("yapp_buffer"), {
      module: "yapp_buffer", clock: "clk", reset: "rst_n",
      resetActiveLow: true, combinational: false,
    });
    t = ops.createAgent(t, {
      name: "cmd",
      inputs: [
        { name: "in_data", width: 8 },
        { name: "in_addr", width: 2 },
        { name: "in_valid", width: 1 },
      ],
      outputs: [{ name: "in_ready", width: 1 }],
    });
    t = ops.createAgent(t, {
      name: "rsp",
      inputs: [{ name: "out_ready", width: 1 }],
      outputs: [
        { name: "out_data", width: 8 },
        { name: "out_addr", width: 2 },
        { name: "out_valid", width: 1 },
      ],
    });
    t = ops.addScoreboard(t, {
      name: "pkt_sb", source: "cmd", monitor: "rsp",
      match: "out_of_order", matchKey: "out_addr",
    });
    return ops.addCoverage(t, "cmd");
  };
  const text = tutorial();

  // the tutorial's YAML listing IS what the gestures write (the listing claimed a
  // config that generated a bench which did not elaborate; now it cannot drift)
  const doc = readFileSync("docs/tutorial-yapp-buffer.md", "utf8").replace(/\r\n/g, "\n");
  const listing = /```yaml\n([\s\S]*?)```/.exec(doc)?.[1];
  assert.ok(listing, "the tutorial has no ```yaml listing");
  assert.equal(listing, text.replace(/\r\n/g, "\n"),
    "docs/tutorial-yapp-buffer.md: the YAML listing is not what the mutations write");

  const dir = generate("yapp_buffer", text, [
    "cmd_if.sv", "rsp_if.sv", "cmd_cov.svh", "yapp_buffer_scoreboard.svh",
    "yapp_buffer_env.svh", "yapp_buffer_virtual_sequencer.svh", "tb_top.sv",
  ]);
  const lint = lintDutConnections(join(dir, "tb"));
  const top = readFileSync(lint.tops[0], "utf8");
  // the DUT's reset port IS connected, to a signal that exists (the lint in
  // generate() proved the second half) ...
  const rst = lint.connections.filter((c) => c.port === "rst_n");
  assert.equal(rst.length, 1, `the DUT's rst_n is not connected:\n${top}`);
  // ... and somebody DRIVES it: the top's generated reset block, active-low
  assert.match(top, /^\s*logic rst_n;/m, "tb_top does not declare the reset net");
  assert.match(top, /rst_n = 1'b0;\s*\/\/ assert[\s\S]*rst_n = 1'b1;\s*\/\/ deassert/,
    "tb_top does not drive the reset (assert low, release high)");
  for (const f of ["cmd_if.sv", "rsp_if.sv"]) {
    assert.match(readFileSync(join(dir, "tb", f), "utf8"), /input rst_n\)/,
      `${f} does not take the reset`);
  }
  console.log("  ok    tutorial: the DUT's reset is declared, driven by tb_top and connected");

  // the POLARITY is honoured by the generated block (an active-high `rst`)
  let high = ops.setDut(ops.newConfigText("hi"), {
    module: "hi", clock: "clk", reset: "rst", resetActiveLow: false, combinational: false,
  });
  high = ops.createAgent(high, {
    name: "a", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "dout", width: 8 }],
  });
  assert.deepEqual(ops.parseQuvm(high).reset, { active_low: false, external: true });
  const hiDir = generate("reset_active_high", high, ["tb_top.sv"]);
  assert.match(readFileSync(join(hiDir, "tb", "tb_top.sv"), "utf8"),
    /rst = 1'b1;\s*\/\/ assert[\s\S]*rst = 1'b0;\s*\/\/ deassert/,
    "the active-high reset is not asserted high / released low");
  console.log("  ok    reset: the active-high polarity reaches tb_top's reset generator");

  // THE OLD SHAPE — the same bench without `reset: {external: true}` (what every
  // earlier Architect wrote). quick-uvm 1.1.0 exited 0 with a dangling reference
  // (the lint named it); 1.2.0 (arcadie-cracan/QuickUVM#119) INFERS the
  // top-driven reset for this shape, as every supported generator does: the bench is the
  // one above, and the `reset-undriven` finding is silent on it (test:configcheck).
  // An explicit `external: false` with no agent declaring the port is REFUSED —
  // the shape the finding reports, with the `external` repair.
  const oldShape = ops.setResetDomainField(text, "rst_n", "external", false);
  assert.equal(ops.parseQuvm(oldShape).reset, undefined, "the old shape has no `reset:` block");
  const od = mkdtempSync(join(tmpdir(), "quickuvm-e2e-oldreset-"));
  writeFileSync(join(od, "m.quickuvm.yaml"), oldShape);
  const r = quickUvm(["generate", "-c", join(od, "m.quickuvm.yaml"), "-o", join(od, "tb")], od);
  assert.equal(r.status, 0, `the old shape no longer generates:\n${(r.stdout ?? "") + (r.stderr ?? "")}`);
  assert.deepEqual(lintDutConnections(join(od, "tb")).problems, [], "the old shape's top has a dangling reference again (1.1.0's)");
  const inferred = readFileSync(join(od, "tb", "tb_top.sv"), "utf8");
  assert.match(inferred, /^\s*logic rst_n;/m, "clean, but nobody declares the reset net");
  assert.match(inferred, /rst_n = 1'b1;\s*\/\/ deassert/, "clean, but nobody drives the reset");
  const fd = mkdtempSync(join(tmpdir(), "quickuvm-e2e-falsereset-"));
  writeFileSync(join(fd, "m.quickuvm.yaml"), `${oldShape}reset: { external: false }\n`);
  const fr = quickUvm(["generate", "-c", join(fd, "m.quickuvm.yaml"), "-o", join(fd, "tb")], fd);
  assert.notEqual(fr.status, 0, "an explicit `external: false` nobody backs is generated now — the reset-undriven finding must go");
  assert.match((fr.stdout ?? "") + (fr.stderr ?? ""), /driven by nobody/);
  console.log("  ok    reset: the old shape (no external) — the generator INFERS the top-driven reset; an explicit `external: false` nobody backs is refused");

  // the AGENT-DRIVEN shape stays legal: the port among an agent's inputs, no
  // `external` (setDut derives that), and the interface then has the signal
  let driven = ops.addAgentPorts(oldShape, "cmd", {
    inputs: [{ name: "rst_n", width: 1 }], outputs: [],
  });
  driven = ops.setDut(driven, {
    module: "yapp_buffer", clock: "clk", reset: "rst_n",
    resetActiveLow: true, combinational: false,
  });
  assert.equal(ops.parseQuvm(driven).reset, undefined, "external next to an agent-declared reset");
  generate("reset_agent_driven", driven, ["cmd_if.sv", "tb_top.sv"]);
  // ... and `external: true` next to it is the generator's own wall — which the
  // mutation says first (the guard and the wall agree, checked in both directions)
  assert.throws(() => ops.setResetDomainField(driven, "rst_n", "external", true), /agent's ports/);
  const both = driven + "reset: { external: true }\n";
  assert.equal(ops.parseQuvm(both).reset.external, true, "the hand-written pair did not apply");
  const bd = mkdtempSync(join(tmpdir(), "quickuvm-e2e-bothreset-"));
  writeFileSync(join(bd, "m.quickuvm.yaml"), both);
  const rb = quickUvm(["generate", "-c", join(bd, "m.quickuvm.yaml"), "-o", join(bd, "tb")], bd);
  assert.notEqual(rb.status, 0, "external + agent-declared reset should be refused");
  assert.match((rb.stdout ?? "") + (rb.stderr ?? ""), /must not also be an agent port/);
  console.log("  ok    reset: agent-driven (the port in an agent, no external) generates; both at once = REFUSED");

  // `reset_port` (review): an agent drives the reset through its own port. With
  // dut.reset left at its `rst_n` default the top dangles as before, `external:
  // true` is REFUSED there — the repair is `clearDutReset`.
  let rp = ops.createAgent(ops.newConfigText("rp"), {
    name: "a", inputs: [{ name: "din", width: 8 }, { name: "arst", width: 1 }], outputs: [],
  });
  rp = ops.setAgentField(rp, "a", "reset_port", "arst");
  rp += "dut: { name: rp, clock: clk }\n";
  assert.equal(ops.parseQuvm(rp).dut.reset, undefined, "the key is absent: the generator's default");
  const rd = mkdtempSync(join(tmpdir(), "quickuvm-e2e-resetport-"));
  writeFileSync(join(rd, "m.quickuvm.yaml"), rp);
  const rr = quickUvm(["generate", "-c", join(rd, "m.quickuvm.yaml"), "-o", join(rd, "tb")], rd);
  // (quick-uvm 1.1.0 exited 0 with `.rst_n(a_if_inst.rst_n)`, a signal nobody
  // declared; every supported generator refuses the file and names the repair)
  assert.notEqual(rr.status, 0, `quick-uvm ${GEN} generates a reset_port agent next to the default dut.reset — read tb_top`);
  assert.match((rr.stdout ?? "") + (rr.stderr ?? ""), /`dut\.reset: ''`/, "the generator refused it for another reason");
  assert.throws(() => ops.setResetDomainField(rp, "rst_n", "external", true), /reset_port/);
  generate("reset_port_cleared", ops.clearDutReset(rp), ["a_if.sv", "tb_top.sv"]);
  console.log("  ok    reset: reset_port — the default dut.reset next to a reset_port agent is refused by the generator; clearDutReset repairs it");

  // `kind: selftest` (review): a DUT-less top. The kind switch must take
  // `external: true` away — with it the interfaces take a `rst_n` input the top
  // never connects, and the drivers wait on it forever (exit 0).
  let st = ops.setDut(ops.newConfigText("st"), {
    module: "st", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false,
  });
  st = ops.createAgent(st, {
    name: "a", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "dout", width: 8 }],
  });
  for (const tname of ops.parseQuvm(st).tests.map((x) => x.name)) {
    st = ops.removeTest(st, tname);
  }
  st = ops.setBenchField(st, "layout", "packaged");
  assert.deepEqual(ops.parseQuvm(st).reset, { external: true });
  const selftest = ops.setBenchField(st, "kind", "selftest");
  assert.equal(ops.parseQuvm(selftest).reset, undefined, "the selftest kept `external: true`");
  const sd = generate("selftest", selftest, ["a_driver.svh", "a_if.sv"]);
  const waits = (dir) =>
    /wait\s*\(\s*vif\.rst_n/.test(readFileSync(
      listFiles(join(dir, "tb")).find((f) => basename(f) === "a_driver.svh"), "utf8"));
  // THE INVARIANT, whatever the generator: a driver that waits on the reset needs a
  // top that drives it. On 1.1.0 the selftest Architect writes has no reset at all;
  // with the upstream fix the reset is inferred there too and the top generates it.
  const topOf = (dir) =>
    readFileSync(listFiles(join(dir, "tb")).find((f) => basename(f) === "tb_top.sv"), "utf8");
  const drivesReset = (dir) => /a_if a_if_inst \(\.clk\(clk\), \.rst_n\(rst_n\)\);/.test(topOf(dir));
  assert.equal(waits(sd), drivesReset(sd),
    "the selftest's driver waits on a reset the top does not drive (or the reverse)");
  // the same selftest WITH the flag: quick-uvm 1.1.0 hung that bench (its top
  // left `rst_n` unconnected while the drivers waited on it); every supported
  // generator drives the reset — the same bench as without the key
  const stuck = selftest + "reset: { external: true }\n";
  const xd = mkdtempSync(join(tmpdir(), "quickuvm-e2e-selftest-ext-"));
  writeFileSync(join(xd, "m.quickuvm.yaml"), stuck);
  const xr = quickUvm(["generate", "-c", join(xd, "m.quickuvm.yaml"), "-o", join(xd, "tb")], xd);
  assert.equal(xr.status, 0, `quick-uvm ${GEN} refuses a selftest with \`external: true\`:\n${(xr.stdout ?? "") + (xr.stderr ?? "")}`);
  assert.ok(drivesReset(xd), "a selftest with `external: true`: the top does not drive the reset into the interface — the hang of 1.1.0");
  assert.ok(waits(xd), "the top drives a reset no driver waits on");
  console.log("  ok    reset: selftest — with `external: true` too, the selftest top drives the reset its drivers wait on");
}

// --- scenario 16 (docs/08 R24): the "New testbench" TEMPLATES. Each plan is a fold
// of the mutations above over a new skeleton; here each one is generated for real —
// a template that writes a config quick-uvm refuses is worse than no template.
{
  await esbuild.build({
    entryPoints: ["src/templates.ts"],
    outfile: join(outDir, "templates.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    logLevel: "silent",
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  });
  const T = await import(pathToFileURL(join(outDir, "templates.mjs")));
  const model = JSON.parse(readFileSync("examples/model.json", "utf8"));
  const port = (name, dir, width = 1) => ({
    name, dir, type: "logic", width, unpacked_dims: null, elem_width: null, loc: null,
  });
  const tbTop = (dir) =>
    readFileSync(listFiles(join(dir, "tb")).find((f) => basename(f) === "tb_top.sv"), "utf8");

  // one agent per interface, on the regression design
  const iface = T.planTemplate(model, "demo_top.u_soc", "per-interface");
  generate("tpl_per_interface", iface.text, ["bus_if.sv", "tb_top.sv"]);

  // one agent per clock domain: two clocks, two resets, each agent on its own
  const cdc = {
    schema_version: 1,
    tops: ["cdc_fifo"],
    modules: {
      cdc_fifo: {
        ports: [
          port("src_clk_i", "in"), port("src_rst_ni", "in"),
          port("src_data_i", "in", 8), port("src_valid_i", "in"), port("src_ready_o", "out"),
          port("dst_clk_i", "in"), port("dst_rst_ni", "in"),
          port("dst_data_o", "out", 8), port("dst_valid_o", "out"), port("dst_ready_i", "in"),
        ],
        iface_ports: [],
        loc: null,
      },
    },
    instances: [{ path: "cdc_fifo", module: "cdc_fifo", params: {}, loc: null }],
    views: {},
  };
  const clk = T.planTemplate(cdc, "cdc_fifo", "per-clock");
  const clkTop = tbTop(generate("tpl_per_clock", clk.text, ["clkgen.sv", "src_if.sv", "dst_if.sv"]));
  assert.match(clkTop, /src_if src_if_inst \(\.clk\(src_clk_i\), \.src_rst_ni\(src_rst_ni\)\)/);
  assert.match(clkTop, /dst_if dst_if_inst \(\.clk\(dst_clk_i\), \.dst_rst_ni\(dst_rst_ni\)\)/,
    "each agent's interface is on ITS clock and reset");
  // both resets reach the DUT itself (not only the interfaces asserted above)
  const dutInst = /cdc_fifo dut_inst \(([\s\S]*?)\);/.exec(clkTop)?.[1] ?? "";
  assert.match(dutInst, /\.src_rst_ni\(src_rst_ni\)/, "the first reset is connected to the DUT");
  assert.match(dutInst, /\.dst_rst_ni\(dst_rst_ni\)/, "the second reset is connected to the DUT");

  // what the Signals view's "Unconnected" folders state (two DIFFERENT rules,
  // probed one key at a time):
  //  - no `clock:` of its own → the FIRST clock domain of the list;
  const noClock = ops.setAgentField(ops.setAgentField(clk.text, "dst", "clock", ""), "dst", "reset", "");
  assert.match(tbTop(generate("tpl_no_clock", noClock, ["tb_top.sv"])),
    /dst_if dst_if_inst \(\.clk\(src_clk_i\), \.src_rst_ni\(src_rst_ni\)\)/,
    "quick-uvm no longer puts an agent without `clock:` on the first domain — the Signals view lies");
  //  - no `reset:` of its own → the reset RELEASED ON ITS CLOCK, not the first
  const noReset = ops.setAgentField(clk.text, "dst", "reset", "");
  assert.match(tbTop(generate("tpl_no_reset", noReset, ["tb_top.sv"])),
    /dst_if dst_if_inst \(\.clk\(dst_clk_i\), \.dst_rst_ni\(dst_rst_ni\)\)/,
    "quick-uvm no longer binds an agent without `reset:` to its clock's reset — the Signals view lies");

  // ONE reset under a clock list: the template declares it as a one-entry list,
  // because with the plain mapping quick-uvm generates no reset at all
  const bridge = {
    schema_version: 1,
    tops: ["bridge"],
    modules: {
      bridge: {
        ports: [
          port("clk", "in"), port("rst_n", "in"), port("fast_clk", "in"),
          port("req", "in"), port("ack", "out"), port("fast_data", "in", 4), port("fast_vld", "out"),
        ],
        iface_ports: [],
        loc: null,
      },
    },
    instances: [{ path: "bridge", module: "bridge", params: {}, loc: null }],
    views: {},
  };
  const shared = T.planTemplate(bridge, "bridge", "per-clock");
  const sharedTop = tbTop(generate("tpl_shared_reset", shared.text, ["clkgen.sv", "tb_top.sv"]));
  const sharedDut = /bridge dut_inst \(([\s\S]*?)\);/.exec(sharedTop)?.[1] ?? "";
  assert.match(sharedDut, /\.rst_n\(rst_n\)/, "the shared reset is connected to the DUT");
  assert.match(sharedTop, /fast_if fast_if_inst \(\.clk\(fast_clk\), \.rst_n\(rst_n\)\)/,
    "the agent of the other domain gets the shared reset");
  // `collapseResets` is the Properties panel's own gesture: a one-entry list
  // back to the single mapping. Since D25 the mapping it writes is TOP-DRIVEN
  // (`external: true`), which quick-uvm's multi-domain path does read — so the
  // gesture no longer walks into the hazard below
  const mapped = ops.collapseResets(shared.text);
  assert.deepEqual(ops.parseQuvm(mapped).reset, { external: true });
  const dutOf = (top) => /bridge dut_inst \(([\s\S]*?)\);/.exec(top)?.[1] ?? "";
  const mappedTop = tbTop(generate("tpl_shared_reset_mapping", mapped, ["tb_top.sv"]));
  assert.match(dutOf(mappedTop), /\.rst_n\(rst_n\)/,
    "a top-driven single reset under a clock list is not connected to the DUT");
  // the old hazard: the same bench with the PLAIN mapping (no `external` — a
  // hand-written or pre-D25 config) had no reset on quick-uvm 1.1.0; every
  // supported generator infers the top-driven reset, and the Signals view says so
  const plain = ops.setResetDomainField(mapped, "rst_n", "external", false);
  assert.equal(ops.parseQuvm(plain).reset, undefined);
  const plainTop = tbTop(generate("tpl_shared_reset_plain", plain, ["tb_top.sv"]));
  assert.match(dutOf(plainTop), /\.rst_n\(rst_n\)/,
    "a plain reset mapping under a clock list generates no reset again (1.1.0's hazard) — the Signals view says it is driven by the testbench top");
  console.log("  ok    templates: a plain reset mapping under a clock list — the generator INFERS the top-driven reset");

  // composition from the sub-blocks, on the regression design: 5 subenvs, 3 block
  // configs with a boundary agent each
  const comp = T.planTemplate(model, "demo_top.u_soc", "composition");
  generate("soc_top", comp.text, ["tb_top.sv"],
    Object.fromEntries(comp.children.map((c) => [c.file, c.text])));

  // ... and with a connection the design draws: the physical assign, the
  // destination's agent passive (an active one is refused — scenario 6)
  const sys = {
    schema_version: 1,
    tops: ["sys"],
    modules: {
      sys: { ports: [port("din", "in", 8), port("dout", "out", 8)], iface_ports: [], loc: null },
      prod: { ports: [port("d_i", "in", 8), port("q_o", "out", 8)], iface_ports: [], loc: null },
      cons: { ports: [port("d_i", "in", 8), port("q_o", "out", 8)], iface_ports: [], loc: null },
    },
    instances: [
      { path: "sys", module: "sys", params: {}, loc: null },
      { path: "sys.u_p", module: "prod", params: {}, loc: null },
      { path: "sys.u_c", module: "cons", params: {}, loc: null },
    ],
    views: {
      sys: {
        module: "sys",
        pins: [],
        nets: [{ name: "mid", endpoints: ["u_p.q_o", "u_c.d_i"], fanout: 1, render: "wire" }],
      },
    },
  };
  const wired = T.planTemplate(sys, "sys", "composition");
  const wiredTop = tbTop(generate("sys", wired.text, ["tb_top.sv"],
    Object.fromEntries(wired.children.map((c) => [c.file, c.text]))));
  assert.match(wiredTop, /assign\s+\S*d_i\s*=\s*\S*q_o/, "the connection is a physical assign in tb_top");
  console.log("  ok    templates: per-interface, per-clock (+ the unassigned default), composition (+ wired)");
}

// --- scenario 17 (docs/07 "Interim", Nov 2026): THE FIRST `analysis:` ENTRY.
// Without the key quick-uvm infers a scoreboard and a coverage collector on the
// primary agent; writing ANY entry switches it to declared mode and both are
// gone. A gesture that adds one scoreboard therefore took the coverage away,
// and one that adds coverage took both — silently. The generator is asked
// (`resolve`) before and after: what was inferred must still be there.
{
  await esbuild.build({
    entryPoints: ["src/resolved.ts"],
    outfile: join(outDir, "resolved.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    logLevel: "silent",
  });
  const R = await import(pathToFileURL(join(outDir, "resolved.mjs")));
  const resolveOf = (text, extra = {}) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-resolve-"));
    const f = join(d, "b.quickuvm.yaml");
    writeFileSync(f, text);
    for (const [name, body] of Object.entries(extra)) {
      writeFileSync(join(d, name), body);
    }
    const r = quickUvm(["resolve", "-c", f], d);
    assert.equal(r.status, 0, `quick-uvm resolve failed:\n${r.stdout}${r.stderr}`);
    const parsed = R.parseResolved(r.stdout);
    assert.ok(parsed, `resolve printed something that is not a resolved config:\n${r.stdout.slice(0, 300)}`);
    return parsed;
  };
  const shape = (res) => ({
    mode: res.analysis.mode,
    scoreboards: res.analysis.scoreboards.map((s) => `${s.name}@${s.source}`).sort(),
    coverage: res.analysis.coverage.map((c) => c.agent).sort(),
    inferred: R.inferredComponents(res).map((c) => c.id).sort(),
  });

  // the tutorial bench before its first analysis gesture
  let base = ops.setDut(ops.newConfigText("yapp_buffer"), {
    module: "yapp_buffer", clock: "clk", reset: "rst_n",
    resetActiveLow: true, combinational: false,
  });
  base = ops.createAgent(base, {
    name: "cmd",
    inputs: [{ name: "in_data", width: 8 }, { name: "in_addr", width: 2 }, { name: "in_valid", width: 1 }],
    outputs: [{ name: "in_ready", width: 1 }],
  });
  base = ops.createAgent(base, {
    name: "rsp",
    inputs: [{ name: "out_ready", width: 1 }],
    outputs: [{ name: "out_data", width: 8 }, { name: "out_addr", width: 2 }, { name: "out_valid", width: 1 }],
  });
  const live = ["cmd", "rsp"];
  const implicit = resolveOf(base);
  // what the rule is built on — if a quick-uvm release infers something else,
  // this is the line that says so
  assert.deepEqual(shape(implicit), {
    mode: "implicit", scoreboards: ["sbd@cmd"], coverage: ["cmd"], inferred: ["cov:cmd", "sb:sbd"],
  });

  // the plan trusts an answer only when its agents are the live configuration's,
  // in order: that is what `resolve` must keep reporting
  assert.deepEqual(implicit.agents.map((x) => x.name), live);
  assert.equal(R.keepOnFirstAnalysis(implicit, ["rsp", "cmd"], { kind: "coverage", agent: "rsp" }).known, false);

  // THE OLD BEHAVIOUR, as a mutation proof: the bare mutations lose what was inferred
  assert.deepEqual(
    shape(resolveOf(ops.addScoreboard(base, { name: "pkt_sb", source: "cmd", monitor: "rsp" }))),
    { mode: "declared", scoreboards: ["pkt_sb@cmd"], coverage: [], inferred: [] },
    "the bare addScoreboard no longer drops the inferred coverage: the fold may be redundant now"
  );
  assert.deepEqual(
    shape(resolveOf(ops.addCoverage(base, "rsp"))),
    { mode: "declared", scoreboards: [], coverage: ["rsp"], inferred: [] },
    "the bare addCoverage no longer drops the inferred scoreboard and collector"
  );

  // 1. the tutorial's gesture: a scoreboard on cmd — the inferred one's source.
  //    It REPLACES sbd; the coverage on cmd survives. And the text is the
  //    tutorial's listing: the gesture alone now writes what steps 5 + 6 wrote.
  const sbSpec = { name: "pkt_sb", source: "cmd", monitor: "rsp", match: "out_of_order", matchKey: "out_addr" };
  const p1 = R.keepOnFirstAnalysis(implicit, live, { kind: "scoreboard", source: "cmd" });
  assert.deepEqual([p1.known, p1.replaced, p1.coverage], [true, ["sbd"], ["cmd"]]);
  const t1 = ops.addScoreboardKeeping(base, sbSpec, p1);
  assert.deepEqual(shape(resolveOf(t1)), {
    mode: "declared", scoreboards: ["pkt_sb@cmd"], coverage: ["cmd"], inferred: [],
  });
  const tutorialDoc = readFileSync("docs/tutorial-yapp-buffer.md", "utf8").replace(/\r\n/g, "\n");
  assert.equal(/```yaml\n([\s\S]*?)```/.exec(tutorialDoc)?.[1], t1.replace(/\r\n/g, "\n"),
    "the scoreboard gesture on an implicit bench does not write the tutorial's listing");

  // 2. a scoreboard on ANOTHER source keeps the inferred one beside it — and the
  //    bench with both generates (two scoreboards, one per stream)
  const p2 = R.keepOnFirstAnalysis(implicit, live, { kind: "scoreboard", source: "rsp" });
  const t2 = ops.addScoreboardKeeping(base, { name: "rsp_sb", source: "rsp" }, p2);
  assert.deepEqual(shape(resolveOf(t2)), {
    mode: "declared", scoreboards: ["rsp_sb@rsp", "sbd@cmd"], coverage: ["cmd"], inferred: [],
  });
  generate("first-analysis-two-sb", t2, ["tb_top.sv", "cmd_cov.svh"]);

  // 3. coverage on another agent keeps the scoreboard AND the inferred collector
  const p3 = R.keepOnFirstAnalysis(implicit, live, { kind: "coverage", agent: "rsp" });
  const t3 = ops.addCoverageKeeping(base, "rsp", p3);
  assert.deepEqual(shape(resolveOf(t3)), {
    mode: "declared", scoreboards: ["sbd@cmd"], coverage: ["cmd", "rsp"], inferred: [],
  });
  generate("first-analysis-cov", t3, ["tb_top.sv", "rsp_cov.svh"]);

  // the invariant behind all three, stated once: nothing inferred is lost unless
  // the plan says it was replaced
  for (const [text, plan] of [[t1, p1], [t2, p2], [t3, p3]]) {
    const after = shape(resolveOf(text));
    for (const id of shape(implicit).inferred) {
      const name = id.slice(id.indexOf(":") + 1);
      const still = id.startsWith("cov:")
        ? after.coverage.includes(name)
        : after.scoreboards.some((s) => s.startsWith(`${name}@`));
      assert.ok(still || plan.replaced.includes(name), `${id} was inferred and is gone without being replaced`);
    }
  }
  console.log("  ok    first analysis entry: what quick-uvm inferred is kept (or replaced on the same source), asked of the generator");

  // --- WHERE NOTHING IS INFERRED (adversarial review, Nov 2026). quick-uvm 1.2.0
  // reported sbd + a collector on agents[0] for ANY bench without `analysis:`;
  // on a replicated agent, a VIP and a composition the generator generates
  // neither, and REFUSES both once declared — keeping the reported set there
  // turned a bench that generated into one that does not. quick-uvm 1.3.0 fixed
  // the report (QuickUVM#121), below the minimum; `inferenceIsReal`
  // still judges these shapes on the LIVE text (`resolve` reads the disk, and
  // an unsaved edit may have made the bench one of them). Each lock holds the
  // facts that rule rests on: it knows the shape and `resolve` reports nothing
  // inferred there (leg 1), the bench generates without the components
  // (leg 2), and the pair 1.2.0 reported (`legacy`), declared, is refused
  // (leg 3) — the day quick-uvm wires one of these shapes, a leg fails and
  // says which.
  const tryGen = (text, extra = {}) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-shape-"));
    const f = join(d, "b.quickuvm.yaml");
    writeFileSync(f, text);
    for (const [name, body] of Object.entries(extra)) {
      writeFileSync(join(d, name), body);
    }
    const r = quickUvm(["generate", "-c", f, "-o", join(d, "tb")], d);
    return { status: r.status, out: `${r.stdout}${r.stderr}`, dir: d };
  };
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]
    );
  const generated = (g, re) =>
    walk(join(g.dir, "tb")).filter((f) => re.test(readFileSync(f, "utf8"))).map((f) => basename(f));
  const shapeLock = (label, text, extra, gesture, bare, keeping, wall, absent) => {
    const cfg = ops.parseQuvm(text);
    const agents = (cfg.agents ?? []).map((x) => x.name);
    // 1. the rule knows the shape, and `resolve` reports nothing inferred for it
    assert.equal(R.inferenceIsReal(cfg), false, `${label}: inferenceIsReal does not know this shape`);
    const reported = resolveOf(text, extra);
    const now = R.inferredComponents(reported).map((c) => c.id).sort();
    assert.deepEqual(now, [], `${label}: quick-uvm resolve reports ${JSON.stringify(now)} here — a ghost would be drawn`);
    // what 1.2.0 answered, whatever this generator answers
    const legacy = {
      ...reported,
      analysis: {
        mode: "implicit",
        scoreboards: [{ name: "sbd", source: agents[0], origin: "inferred" }],
        coverage: [{ agent: agents[0], origin: "inferred" }],
      },
    };
    // 2. the bench generates as it is, WITHOUT the components 1.2.0 reported
    const implicitGen = tryGen(text, extra);
    assert.equal(implicitGen.status, 0, `${label}: the implicit bench does not generate:\n${implicitGen.out.slice(-600)}`);
    for (const [what, re, only] of absent) {
      const hits = generated(implicitGen, re).filter((f) => !only || only.test(f));
      assert.deepEqual(hits, [], `${label}: the generator DOES generate ${what} now (${hits.join(", ")}) — and resolve does not report it`);
    }
    // 3. the plain gesture generates and nothing is kept; the set 1.2.0
    //    reported, declared with it, is refused
    const honest = R.keepOnFirstAnalysis(reported, agents, gesture);
    assert.deepEqual(
      [honest.known, honest.scoreboards, honest.coverage],
      [true, [], []],
      `${label}: the generator's answer would have something kept`
    );
    const plan = R.keepOnFirstAnalysis(legacy, agents, gesture);
    assert.equal(plan.known, true, `${label}: the plan would not have been made`);
    assert.ok(plan.scoreboards.length + plan.coverage.length > 0, `${label}: nothing would have been kept`);
    const plain = tryGen(bare(text), extra);
    assert.equal(plain.status, 0, `${label}: the plain gesture no longer generates:\n${plain.out.slice(-600)}`);
    const kept = tryGen(keeping(text, plan), extra);
    assert.notEqual(kept.status, 0, `${label}: quick-uvm now ACCEPTS the pair declared — it wires this shape`);
    assert.match(kept.out, wall, `${label}: it failed for a reason other than the shape's wall`);
  };

  // a replicated agent: per-replica scoreboards, no collector
  let rep = ops.setDut(ops.newConfigText("pipe"), {
    module: "pipe", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false,
  });
  rep = ops.createAgent(rep, { name: "cmd", inputs: [{ name: "d", width: 8 }], outputs: [{ name: "q", width: 8 }] });
  const repText = rep.replace("    sequence_item: cmd_seq_item\n", "    sequence_item: cmd_seq_item\n    replicas: 3\n");
  assert.notEqual(repText, rep, "the replicas fixture did not apply");
  // the new scoreboard is on ANOTHER name and the same source: sbd is replaced,
  // and what is kept is the collector — the entry the replicated env refuses
  shapeLock(
    "replicas", repText, {},
    { kind: "scoreboard", source: "cmd" },
    (t) => ops.addScoreboard(t, { name: "sbd", source: "cmd" }),
    (t, plan) => ops.addScoreboardKeeping(t, { name: "sbd", source: "cmd" }, plan),
    /replicas/,
    [["a coverage collector in the env", /_cov(_h)?\s*=|_cov\b[^\n]*type_id::create/, /_env\.svh$/]]
  );

  // a VIP: only the agent packages and a manifest are emitted
  let vip = ops.setBenchField(ops.setBenchField(base, "layout", "packaged"), "kind", "vip");
  const vipText = vip.replace(/tests:\n  - \{ name: \w+ \}\n/, ""); // a vip refuses a declared test list
  assert.notEqual(vipText, vip, "the vip fixture did not apply");
  shapeLock(
    "kind: vip", vipText, {},
    { kind: "coverage", agent: "rsp" },
    // the only coverage a VIP accepts is a rich model on the agent it ships (a 1-bit
    // field: a wider coverpoint needs explicit bins)
    (t) => ops.upgradeCoverage(ops.addCoverage(t, "rsp"), "rsp", "out_valid"),
    // (the mutation refuses to declare a scoreboard on a VIP; written with the
    // kind hidden, the generator is still asked)
    (t, plan) => {
      assert.throws(() => ops.addCoverageKeeping(t, "rsp", plan), /not on a VIP/);
      const hidden = t.replace(/^kind: vip$/m, "zz_kind: vip");
      assert.notEqual(hidden, t, "the vip fixture has no `kind: vip` line");
      const kept = ops.upgradeCoverage(ops.addCoverageKeeping(hidden, "rsp", plan), "rsp", "out_valid");
      return kept.replace(/^zz_kind: vip$/m, "kind: vip");
    },
    /kind: vip/,
    [["the scoreboard sbd", /\bsbd\b/, null]]
  );

  // a composition with a boundary agent (hybrid): the top env wires the blocks'
  // envs; `analysis.coverage` and a single-stream scoreboard are refused there
  const blocks = {
    "producer.quickuvm.yaml": [
      "project: {name: producer}",
      'dut: {name: producer, clock: clk, reset: "", combinational: true}',
      "agents:",
      "  - name: prod_agent",
      "    interface: prod_if",
      "    sequence_item: prod_item",
      "    ports:",
      "      inputs: [{name: pin, width: 8}]",
      "      outputs: [{name: dout, width: 8, randomize: false}]",
      "",
    ].join("\n"),
    "consumer.quickuvm.yaml": [
      "project: {name: consumer}",
      'dut: {name: consumer, clock: clk, reset: "", combinational: true}',
      "agents:",
      "  - name: cons_agent",
      "    interface: cons_if",
      "    sequence_item: cons_item",
      "    active: false",
      "    ports:",
      "      inputs: [{name: din, width: 8}]",
      "      outputs: [{name: cout, width: 8, randomize: false}]",
      "",
    ].join("\n"),
  };
  let hyb = ops.setDut(ops.newConfigText("sys_top"), {
    module: "sys_top", clock: "clk", reset: null, resetActiveLow: false, combinational: true,
  });
  hyb = ops.createSubenvs(hyb, [
    { name: "p1", config: "producer.quickuvm.yaml", params: {} },
    { name: "c1", config: "consumer.quickuvm.yaml", params: {} },
  ]);
  hyb = ops.addConnections(hyb, [{ from: "p1.dout", to: "c1.din" }]);
  hyb = ops.createAgent(hyb, { name: "topcmd", inputs: [{ name: "z", width: 8 }], outputs: [] });
  const xsb = { name: "xsb", source: "p1.prod_agent", monitor: "c1.cons_agent" };
  shapeLock(
    "hybrid composition", hyb, blocks,
    { kind: "scoreboard", source: "p1.prod_agent" },
    (t) => ops.addScoreboard(t, xsb),
    // (the mutation refuses to declare the pair on a composition — scenario 21;
    // written around it, the generator is still asked)
    (t, plan) => {
      assert.throws(() => ops.addScoreboardKeeping(t, xsb, plan), /no composition \(subenvs\) on a bench with/);
      return aroundComposition(t, (x) => ops.addScoreboardKeeping(x, xsb, plan));
    },
    /subenvs/,
    [
      ["the scoreboard sbd in the top env", /\bsbd\b/, /^sys_top_env\.svh$/],
      ["a collector on the boundary agent", /topcmd_cov/, /^sys_top_env\.svh$/],
    ]
  );
  // a selftest DOES infer: it really generates the inferred scoreboard
  const selftest = ops.setBenchField(ops.setBenchField(base, "layout", "packaged"), "kind", "selftest");
  assert.equal(R.inferenceIsReal(ops.parseQuvm(selftest)), true);
  const stGen = tryGen(selftest);
  assert.equal(stGen.status, 0, `the selftest does not generate:\n${stGen.out.slice(-400)}`);
  assert.ok(generated(stGen, /\bsbd\b/).some((f) => /_env\.svh$/.test(f)), "a selftest no longer generates sbd");
  console.log(
    "  ok    where the implicit pair is not generated (replicas, vip, hybrid): resolve reports nothing inferred, the plain gesture generates, the pair declared is refused"
  );

  // The short forms of `analysis:` (Dec 2026). A null in any spelling — an
  // anchored one, an alias of one — is implicit mode; `""` and `[]` are
  // REFUSED by quick-uvm (a model-type error). The add gestures threw the YAML
  // library's sentence on `""`, `[]` and an alias: each now writes a file
  // the generator accepts, in declared mode, with the new entry.
  const resolveStatus = (text) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-resolve-"));
    const f = join(d, "b.quickuvm.yaml");
    writeFileSync(f, text);
    const r = quickUvm(["resolve", "-c", f], d);
    return r.status === 0 ? R.parseResolved(r.stdout)?.analysis.mode ?? "?" : "refused";
  };
  // (the alias's anchor sits on a key the generator accepts as null: a test's `vseq`)
  const anchoredTest = base.replace("- { name: yapp_buffer_test }", "- { name: yapp_buffer_test, vseq: &n ~ }");
  assert.notEqual(anchoredTest, base, "the base bench's test line changed: re-anchor the alias case");
  const shortForms = {
    "an anchored null": [base, "analysis: &a\n", "implicit"],
    "an alias of a null": [anchoredTest, "analysis: *n\n", "implicit"],
    "an empty string": [base, 'analysis: ""\n', "refused"],
    "an empty list": [base, "analysis: []\n", "refused"],
  };
  for (const [what, [head, tail, mode]] of Object.entries(shortForms)) {
    const text = `${head.replace(/\n?$/, "\n")}${tail}`;
    assert.equal(resolveStatus(text), mode, `quick-uvm reads ${what} under analysis: differently now`);
    for (const [gesture, out] of [
      ["addScoreboard", ops.addScoreboard(text, { name: "pkt_sb", source: "cmd", monitor: "rsp" })],
      ["addCoverage", ops.addCoverage(text, "rsp")],
    ]) {
      assert.equal(resolveStatus(out), "declared", `${gesture} on ${what} writes a file quick-uvm does not accept`);
    }
  }
  // a value with something in it is refused, not overwritten — and quick-uvm
  // refuses the file as it stands
  const listed = `${base.replace(/\n?$/, "\n")}analysis: [cmd]\n`;
  assert.equal(resolveStatus(listed), "refused");
  assert.throws(() => ops.addCoverage(listed, "rsp"), /analysis is a list, not a mapping/);
  console.log(
    "  ok    analysis: short forms — a null in any spelling is implicit, \"\" and [] are refused; the add gestures write a declared file the generator accepts"
  );
}

// --- scenario 18 (Nov 2026): THE "CANDY LOVERS" SERIES (docs/tutorial-candy-lovers*.md).
// Three things are held here: (1) every YAML listing of the documents is what the
// gestures write — the benches are folded once, in scripts/candy-benches.mjs, the
// way the steps apply them, and each tagged listing is that text or a run of its
// lines; (2) every bench generates and its top passes the elaboration lint;
// (3) the walls the steps talk about are the generator's, checked in both
// directions — the sequence library (decision D28) and the C predictor;
// (4) the code the parts show for the marked sections fits the sections it
// names (the benches are made ready to simulate; the simulation itself was
// done by hand and is recorded in docs/tutorial-candy-lovers.md).
{
  const candy = await import(pathToFileURL(join(process.cwd(), "scripts/candy-benches.mjs")));
  await esbuild.build({
    entryPoints: ["src/resolved.ts"],
    outfile: join(outDir, "resolved-candy.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    logLevel: "silent",
  });
  const R = await import(pathToFileURL(join(outDir, "resolved-candy.mjs")));
  // what the host asks before the first `analysis:` entry: a real `resolve` of the
  // text as it stands, then the plan (docs/07 "Interim")
  const keepOf = (text, gesture) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-candy-resolve-"));
    writeFileSync(join(d, "b.quickuvm.yaml"), text);
    const r = quickUvm(["resolve", "-c", join(d, "b.quickuvm.yaml")], d);
    assert.equal(r.status, 0, `quick-uvm resolve failed:\n${r.stdout}${r.stderr}`);
    const plan = R.keepOnFirstAnalysis(
      R.parseResolved(r.stdout),
      ops.parseQuvm(text).agents.map((a) => a.name),
      gesture
    );
    assert.equal(plan.known, true, "the inferred set of a tutorial bench could not be read");
    return plan;
  };
  const refused = (text) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-candy-wall-"));
    writeFileSync(join(d, "b.quickuvm.yaml"), text);
    const r = quickUvm(["generate", "-c", join(d, "b.quickuvm.yaml"), "-o", join(d, "tb")], d);
    const out = (r.stdout ?? "") + (r.stderr ?? "");
    // a refused first run leaves no folder behind (quick-uvm 1.6.0)
    assert.ok(r.status === 0 || !existsSync(join(d, "tb")), `the refused run wrote an output folder:\n${out.slice(-400)}`);
    return { status: r.status, out, dir: d };
  };
  const read = (dir, f) => readFileSync(join(dir, "tb", f), "utf8");
  // the generated CODE of a file: the templates comment between statements
  const code = (dir, f) => stripComments(read(dir, f));

  /** every tagged listing of a document against the stages of its bench */
  const checkListings = (docPath, stages, mustHave) => {
    // (a Windows checkout has CRLF documents: the tags are matched line by line)
    const doc = readFileSync(docPath, "utf8").replace(/\r\n/g, "\n");
    const listings = candy.taggedListings(doc);
    for (const [stage, listing] of listings) {
      assert.ok(stage in stages, `${docPath}: listing "${stage}" names no step of the bench`);
      const why = candy.listingMismatch(listing, stages[stage]);
      assert.equal(why, null, `${docPath}: the listing "${stage}" is not what the gestures write — ${why}`);
    }
    for (const stage of mustHave) {
      assert.ok(listings.some(([s]) => s === stage), `${docPath}: no listing tagged "${stage}"`);
    }
    // a ```yaml block without a tag would be a listing nothing holds
    const all = (doc.match(/```yaml\n/g) ?? []).length;
    assert.equal(all, listings.length, `${docPath}: ${all - listings.length} YAML listing(s) carry no "listing:" tag`);
    console.log(`  ok    ${docPath}: ${listings.length} listing(s) are what the gestures write`);
  };
  // the lock's own proof: a paraphrased excerpt and a non-contiguous one are caught
  assert.equal(candy.listingMismatch("b: 2\nc: 3\n", "a: 1\nb: 2\nc: 3\n"), null);
  assert.match(candy.listingMismatch("b: 2\nc: 4\n", "a: 1\nb: 2\nc: 3\n"), /not in the configuration/);
  assert.match(candy.listingMismatch("a: 1\nc: 3\n", "a: 1\nb: 2\nc: 3\n"), /contiguous/);

  // ---------------------------------------------------------- part 1: the taster
  const taster = candy.tasterStages(ops, keepOf);
  checkListings("docs/tutorial-candy-lovers-1-taster.md", taster, ["final", "cmodel", "slow"]);
  const td = generate("candy_taster", taster.final, [
    "jb_if.sv", "jb_seq_item.svh", "jb_driver.svh", "jb_monitor.svh", "jb_agent.svh", "jb_seq.svh",
    "one_bean.svh", "same_flavor_run.svh", "gift_box.svh", "gift_box_test.svh",
    "jelly_bean_taster_test.svh", "jb_cov.svh", "jelly_bean_taster_scoreboard.svh",
    "jelly_bean_taster_reference_model.svh", "jelly_bean_taster_env.svh", "tb_top.sv",
  ]);
  // what the steps say the generated text holds
  const item = read(td, "jb_seq_item.svh");
  for (const lit of ["NO_FLAVOR = 3'd0", "CHOCOLATE = 3'd4", "BLUE = 2'd2", "YUCKY = 2'd2"]) {
    assert.ok(item.includes(lit), `jb_seq_item.svh: no enum literal ${lit}`);
  }
  assert.match(item, /rand flavor_e flavor;/);
  assert.match(item, /^\s+taste_e taste;/m, "taste must not be rand: it is the DUT's answer");
  assert.ok(item.includes(`${candy.FLAVOR_RULE};`) && item.includes(`${candy.COLOR_RULE};`),
    "the port constraints did not reach the sequence item");
  assert.match(code(td, "gift_box.svh"),
    /same_flavor_run step_0;\s*same_flavor_run step_1;\s*same_flavor_run step_2;/,
    "the gift box does not start three runs");
  assert.match(read(td, "same_flavor_run.svh"), /int unsigned count = 4;[\s\S]*pragma quickuvm custom body begin/);
  assert.match(code(td, "gift_box_test.svh"), /gift_box seq;[\s\S]*seq\.start\(e\.jb_agnt\.sqr\)/);
  assert.match(code(td, "jelly_bean_taster_test.svh"), /jb_seq seq;/, "the first test runs the default sequence");
  assert.match(read(td, "jb_cov.svh"),
    /flavor_x_color_x_sugar_free_x_sour : cross flavor_cp, color_cp, sugar_free_cp, sour_cp;/);
  assert.match(read(td, "jelly_bean_taster_reference_model.svh"), /UNFILLED_PREDICTOR/,
    "the prediction seam is expected to be the generator's failing stub");
  // the monitor pairs the recipe with the verdict of the NEXT clock (step 2 says so)
  // — with `$cast` up to quick-uvm 1.12.0, with a static cast in later ones
  assert.match(code(td, "jb_monitor.svh"),
    /t\.sour = vif\.sour;\s*@vif\.cb1;\s*(?:void'\(\$cast\(t\.taste, vif\.cb1\.taste\)\)|t\.taste = taste_e'\(vif\.cb1\.taste\));/,
    "the generated monitor no longer samples the verdict one clock after the recipe");
  console.log("  ok    candy 1: enums, constraints, the three sequences, the test's selector and the cross are in the generated text");

  // the variation: the prediction in C — one more file, the DPI bridge
  const cd = generate("candy_taster_c", taster.cmodel, ["jelly_bean_taster_reference_model.c"]);
  assert.match(read(cd, "run.f"), /jelly_bean_taster_reference_model\.c/);
  console.log("  ok    candy 1: the C predictor generates its .c file and lists it in run.f");

  // the exercise: what its text says of the generated files
  const xd = generate("candy_taster_slow", taster.slow, ["slow_tasting_test.svh", "jb_cfg.svh"]);
  assert.match(code(xd, "slow_tasting_test.svh"), /jb_seq seq;/, "the slow test starts the default sequence");
  assert.match(read(xd, "slow_tasting_test.svh"),
    /build_phase_additional begin[\s\S]*super\.build_phase\(phase\);[\s\S]*config_additional begin/);
  assert.match(code(xd, "jelly_bean_taster_base_test.svh"),
    /env_cfg = jelly_bean_taster_env_cfg::type_id::create[\s\S]*env_cfg\.jb_cfg = jb_cfg::type_id::create/);
  assert.match(code(xd, "jb_driver.svh"), /jb_cfg cfg;/, "the driver has no `cfg`");
  assert.match(read(xd, "jb_driver.svh"), /@vif\.cb1;\s*\/\/ pragma quickuvm custom drive_item_additional begin/,
    "the driver's section is not after the bean's clock");
  // it differs from step 8's bench by the third test alone
  for (const f of ["jb_cfg.svh", "jb_driver.svh", "jelly_bean_taster_test.svh", "jelly_bean_taster_env.svh"]) {
    assert.equal(code(xd, f), code(td, f), `${f} differs from step 8's`);
  }
  console.log("  ok    candy 1: the exercise's three sections are where its text says (quick-uvm " + GEN + ")");

  // ------------------------------------------------------- part 2: the subsystem
  const sub = candy.subsystemStages(ops, keepOf);
  checkListings("docs/tutorial-candy-lovers-2-subsystem.md", sub, ["final"]);
  const sd = generate("candy_subsystem", sub.final, [
    "jb1_if.sv", "jb2_if.sv", "two_beans.svh", "three_beans.svh", "recipe_vseq.svh", "recipe_test.svh",
    "jelly_bean_taster_subsystem_virtual_sequencer.svh", "jb1_cov.svh", "jb2_cov.svh",
    "jelly_bean_taster_subsystem_taste1_sb_reference_model.svh",
    "jelly_bean_taster_subsystem_taste2_sb_reference_model.svh", "tb_top.sv",
  ]);
  assert.match(code(sd, "recipe_vseq.svh"),
    /fork\s*jb1_seq1\.start\(p_sequencer\.jb1_sqr\);\s*jb2_seq2\.start\(p_sequencer\.jb2_sqr\);\s*join/);
  assert.match(code(sd, "recipe_vseq.svh"), /two_beans jb1_seq1;\s*three_beans jb2_seq2;/);
  assert.match(code(sd, "recipe_test.svh"), /recipe_vseq seq;[\s\S]*seq\.start\(e\.vsqr\)/);
  console.log("  ok    candy 2: the virtual sequence forks each stream's library sequence, the test starts it");

  // the two copies of the taster are one design
  assert.equal(
    readFileSync("examples-candy/subsystem/jelly_bean_taster.sv", "utf8").replace(/\r\n/g, "\n"),
    readFileSync("examples-candy/taster/jelly_bean_taster.sv", "utf8").replace(/\r\n/g, "\n"),
    "examples-candy/subsystem/jelly_bean_taster.sv is no longer a copy of the taster's"
  );

  // ------------------------------------------------------- part 3: the registers
  const reg = candy.registersStages(ops, keepOf);
  checkListings("docs/tutorial-candy-lovers-3-registers.md", reg, ["agent", "ral", "final"]);
  const rd = generate("candy_registers", reg.final, [
    "bus_if.sv", "bus_driver.svh", "bus_monitor.svh", "reg_adapter.svh",
    "jelly_bean_reg_taster_reg_test.svh", "recipe_reg_test.svh",
    "jelly_bean_reg_taster_reference_model.svh", "jelly_bean_reg_taster_env.svh", "tb_top.sv",
  ]);
  // what step 3 says the three lines of `register_model:` generate
  const renv = code(rd, "jelly_bean_reg_taster_env.svh");
  for (const line of [
    /env_cfg\.reg_model\.default_map\.set_sequencer\(bus_agnt\.sqr, bus_adapter\);/,
    /env_cfg\.reg_model\.default_map\.set_auto_predict\(0\);/,
    /reg_predictor\.map\s*=\s*env_cfg\.reg_model\.default_map;/,
    /reg_predictor\.adapter\s*=\s*bus_adapter;/,
    /bus_agnt\.ap\.connect\(reg_predictor\.bus_in\);/,
  ]) {
    assert.match(renv, line, "the environment's register wiring changed");
  }
  assert.match(code(rd, "jelly_bean_reg_taster_base_test.svh"),
    /env_cfg\.reg_model = taster_reg_block::type_id::create\("reg_model"\);\s*env_cfg\.reg_model\.build\(\);\s*env_cfg\.reg_model\.lock_model\(\);/);
  assert.match(code(rd, "jelly_bean_reg_taster_reg_test.svh"), /class reg_test extends[\s\S]*uvm_reg_hw_reset_seq[\s\S]*uvm_reg_bit_bash_seq/);
  assert.match(read(rd, "jelly_bean_reg_taster_tb_pkg.sv"), /import taster_reg_pkg::\*;/);
  assert.match(code(rd, "bus_monitor.svh"), /if \(tr\.req\) ap\.write\(tr\);/, "emit_when does not gate the monitor");
  // the generated driver completes an item without reading the DUT's outputs —
  // why the read data is a section of the reader's (step 6)
  assert.doesNotMatch(code(rd, "bus_driver.svh"), /tr\.taste\s*=/);
  // the register model the block names exists, with the two names of step 3
  const ral = readFileSync("examples-candy/registers/ral/taster_reg_pkg.sv", "utf8");
  assert.match(ral, /^package taster_reg_pkg;/m);
  assert.match(ral, /class taster_reg_block extends uvm_reg_block;/);
  assert.match(ral, /class recipe_reg_seq extends uvm_reg_sequence/);
  console.log("  ok    candy 3: the register model's wiring, the generated register test and the monitor's gate are in the generated text");

  // ------------------------- the code the parts show for the marked sections
  // Each tagged fragment must fit a section of a generated file of its bench:
  // the benches are made ready to simulate here exactly as `npm run sim:candy`
  // makes them (no simulator in this test — docs/tutorial-candy-lovers.md
  // records the run that was done by hand).
  {
    const dirs = { taster: td, taster_c: cd, taster_slow: xd, subsystem: sd, registers: rd };
    const taken = new Map();
    for (const bench of candy.SIM_BENCHES) {
      const tb = join(dirs[bench.name], "tb");
      const generated = Object.fromEntries(
        readdirSync(tb, { withFileTypes: true })
          .filter((e) => e.isFile())
          .map((e) => [e.name, readFileSync(join(tb, e.name), "utf8")])
      );
      const seams = candy.taggedSeams(readFileSync(bench.doc, "utf8"));
      const { files, applied } = candy.readyToSimulate(bench, generated, seams, (p) => readFileSync(p, "utf8"));
      // the real RTL replaced the stub: the generated one has no logic of its own
      assert.equal(files[`tb/${basename(bench.rtl[0])}`], readFileSync(bench.rtl[0], "utf8").replace(/\r\n/g, "\n"));
      assert.ok(generated[basename(bench.rtl[0])], `${bench.name}: no generated stub named ${basename(bench.rtl[0])}`);
      for (const t of bench.tests) {
        assert.ok(Object.values(files).some((f) => new RegExp(`class ${t} extends`).test(f)),
          `${bench.name}: no generated test class ${t}`);
      }
      const set = taken.get(bench.doc) ?? new Set();
      applied.forEach((a) => set.add(a));
      taken.set(bench.doc, set);
    }
    let count = 0;
    for (const [docPath, set] of taken) {
      const doc = readFileSync(docPath, "utf8").replace(/\r\n/g, "\n");
      for (const s of candy.taggedSeams(doc)) {
        assert.ok(set.has(`${s.file}:${s.section}`),
          `${docPath}: the code shown for ${s.file}:${s.section} fits no section of a generated bench`);
        count++;
      }
      // a fenced block of code without a tag would be code nothing ties to a section
      const fenced = (doc.replace(/\r\n/g, "\n").match(/```(systemverilog|c)\n/g) ?? []).length;
      assert.equal(fenced, candy.taggedSeams(doc).length, `${docPath}: a code block carries no "seam:" tag`);
    }
    // the applier's own proof: a fragment for a section that does not exist is refused
    assert.throws(() => candy.applySeam("task t;\nendtask\n", { file: "x.svh", section: "body", code: "x" }), /no section/);
    console.log(`  ok    candy: ${count} code fragment(s) of the parts fit the marked sections they name (ready to simulate; not simulated here)`);

    // "The copy stays" (parts 1–3): the real RTL copied over the generated stub
    // is left alone by the next "Generate testbench" (quick-uvm 1.6.0,
    // QuickUVM#136). Asked with each part's own design file — the generator
    // tells a design from its stub by the file's lines.
    for (const bench of candy.SIM_BENCHES) {
      const dir = dirs[bench.name];
      const dutFile = join(dir, "tb", basename(bench.rtl[0]));
      const design = readFileSync(bench.rtl[0], "utf8");
      assert.notEqual(readFileSync(dutFile, "utf8"), design, `${bench.name}: the generated stub is already the design`);
      writeFileSync(dutFile, design);
      const again = quickUvm(["generate", "-c", join(dir, `candy_${bench.name}.quickuvm.yaml`), "-o", join(dir, "tb")], dir);
      const said = (again.stdout ?? "") + (again.stderr ?? "");
      assert.equal(again.status, 0, `${bench.name}: generating over the copied design failed:\n${said.slice(-600)}`);
      assert.equal(readFileSync(dutFile, "utf8"), design, `${bench.name}: the design copied over the stub was rewritten`);
      assert.match(said, new RegExp(`\\[=\\][^\\n]*${basename(bench.rtl[0]).replace(".", "\\.")}`),
        `${bench.name}: the kept design is not listed:\n${said.slice(-600)}`);
    }
    console.log(`  ok    candy: each part's real RTL, copied over the generated stub, is left alone by the next generation (${candy.SIM_BENCHES.length} benches)`);
  }

  // ------------------------------------------ the walls, in both directions
  // (a) the sequence library's namespace: two sequences of one name would be ONE
  //     generated file. quick-uvm refuses it (since 1.6.0, QuickUVM#129; before,
  //     exit 0 and the file included twice) — and the mutation refuses first
  const dupWall = sub.sequences.replace("- { name: three_beans, count: 3 }", "- { name: two_beans, count: 3 }");
  assert.notEqual(dupWall, sub.sequences);
  assert.throws(() => ops.addAgentSequence(sub.sequences, "jb2", { name: "two_beans", kind: "random" }),
    /already has a sequence/);
  {
    const dup = refused(dupWall);
    assert.notEqual(dup.status, 0, "one sequence name on two agents: expected the generator to refuse it");
    assert.match(dup.out, /Two generated files are named 'two_beans\.svh'/, `refused for another reason:\n${dup.out}`);
    console.log("  ok    candy: one sequence name on two agents is refused by the generator (one file for two definitions) and by the mutation");
  }
  // (a2) a constraint typed WITH its closing `;`: the generator renders ONE
  //      statement either way (since 1.6.0, QuickUVM#131; before, `;;` — exit 0,
  //      an item that does not compile). The mutation writes the rule without
  //      it, so typed either way it is the same text.
  {
    assert.equal(
      ops.setAgentPortField(taster.final, "jb", "flavor", "constraint", `${candy.FLAVOR_RULE};`),
      taster.final,
      "the flavor rule typed with a semicolon must be the rule the bench already has"
    );
    const byHand = taster.final.replace(`constraint: ${candy.FLAVOR_RULE}`, `constraint: ${candy.FLAVOR_RULE};`);
    assert.notEqual(byHand, taster.final, "the hand-written semicolon was not applied");
    const semi = refused(byHand);
    assert.equal(semi.status, 0, `a constraint that ends with ; should generate:\n${semi.out}`);
    const item = code(semi.dir, "jb_seq_item.svh");
    assert.ok(item.includes(`${candy.FLAVOR_RULE};`), "the flavor rule is not in the generated item");
    assert.ok(!item.includes(`${candy.FLAVOR_RULE};;`), "the generator doubled the semicolon of a hand-written constraint");
    // ... and the item is the one the bench without the semicolon gets
    const plain = refused(taster.final);
    assert.equal(plain.status, 0, plain.out);
    assert.equal(item, code(plain.dir, "jb_seq_item.svh"), "the two spellings of one rule should be one generated item");
    console.log("  ok    candy: a constraint that ends with ; is rendered as ONE statement, the same item as without it (no finding needed); the mutation writes it without");
    // ... two shapes where the `;` the user types is NOT the generator's own:
    // a bare concatenation as the body of `->` is read as a constraint set and
    // gets no `;`, so the mutation keeps the user's; a real set ends itself, and
    // the mutation drops the `;` after its `}`
    const rendered = (typed) => {
      const r = refused(ops.setAgentPortField(taster.final, "jb", "flavor", "constraint", typed));
      assert.equal(r.status, 0, `${typed}: should generate:\n${r.out}`);
      return code(r.dir, "jb_seq_item.svh").replace(/\s+/g, " ");
    };
    const bare = rendered("sugar_free -> {flavor, color};");
    assert.ok(/sugar_free -> \{flavor, color\};(?! ?;)/.test(bare), "the concatenation's statement has no `;` (or two)");
    const set = rendered("if (sugar_free) { flavor != 0; };");
    assert.ok(/if \(sugar_free\) \{ flavor != 0; \}(?! ?;)/.test(set), "a constraint set is followed by an empty statement");
    console.log("  ok    candy: the `;` a bare concatenation needs is kept, the one after a constraint set's } is dropped");
  }
  // (a3) two agents whose enumerations share a value name: both `typedef enum` would
  //      land in the flat bench's one package. quick-uvm refuses it (since 1.6.0,
  //      QuickUVM#130; before, exit 0 and `*E,DUPIDN`). The mutation refuses the
  //      second enum; written by hand it is the `enum-clash` finding.
  {
    const one = ops.setAgentPortField(sub.agents, "jb1", "jb1_flavor", "enum", { APPLE: 1, CHOCOLATE: 2 });
    assert.throws(() => ops.setAgentPortField(one, "jb2", "jb2_flavor", "enum", { APPLE: 1, CHOCOLATE: 2 }),
      /enum value "APPLE" is already a value of port "jb1_flavor"/);
    const byHand = ops
      .setAgentPortField(one, "jb2", "jb2_flavor", "enum", { X_APPLE: 1, X_CHOCOLATE: 2 })
      .replace("X_APPLE", "APPLE")
      .replace("X_CHOCOLATE", "CHOCOLATE");
    assert.deepEqual(ops.parseQuvm(byHand).agents[1].ports.inputs.find((p) => p.name === "jb2_flavor").enum,
      { APPLE: 1, CHOCOLATE: 2 }, "the hand-written clash was not applied");
    const dup = refused(byHand);
    assert.notEqual(dup.status, 0, "one enum value name on two agents: expected the generator to refuse it");
    assert.match(dup.out, /enum value name '(APPLE|CHOCOLATE)' is declared twice in one package/, `refused for another reason:\n${dup.out}`);
    console.log("  ok    candy: one enum value name on two agents of a flat bench is refused by the generator and by the mutation");
  }
  // (a4) each test's `num_items` is what the default sequences send in THAT test
  //      (QuickUVM#132, fixed in 1.7.0, D32; up to 1.6.0 the one
  //      class `<agent>_seq` repeated the FIRST test's count, and the Items row
  //      said so on every later test). Each test that may start a default
  //      sequence sets its own count in the config DB, the sequences read it; a
  //      test that runs a library sequence sets none, and since 1.9.0 (D34) a
  //      count written on such a test is refused: the gesture drops it, the Items
  //      row is closed there (`itemsUnread` / `testItemsNote`).
  {
    let two = ops.setTestField(sub.sequences, "jelly_bean_taster_subsystem_test", "num_items", 777);
    two = ops.setTestField(ops.addTest(two, "short_test"), "short_test", "num_items", 333);
    two = ops.setTestField(ops.addTest(two, "lib_test"), "lib_test", "num_items", 555);
    two = ops.setTestSequence(two, "lib_test", { agent: "jb1", name: "two_beans" });
    const cfg = ops.parseQuvm(two);
    assert.deepEqual(cfg.tests.map((t) => t.num_items), [777, 333, undefined], "the library-sequence test should have lost its count");
    assert.deepEqual(cfg.tests[2].sequence, { agent: "jb1", name: "two_beans" }, "the library sequence was not selected");
    assert.deepEqual([0, 1].map((i) => ops.testItemsNote(cfg, i)), [null, null]);
    assert.equal(ops.testItemsNote(cfg, 2).kind, "library");
    const r = refused(two);
    assert.equal(r.status, 0, `a bench with three tests should generate:\n${r.out}`);
    const files = readdirSync(join(r.dir, "tb")).filter((f) => /\.svh?$/.test(f));
    const holding = (n) => files.filter((f) => new RegExp(`\\b${n}\\b`).test(code(r.dir, f))).sort();
    const setOf = (f) => [...code(r.dir, f).matchAll(/uvm_config_db#\(int unsigned\)::set\(this, "\*", "num_items", (\d+)\);/g)].map((m) => m[1]);
    // each test sets its own count; the default sequences read it (the first
    // default-sequence test's count is only their fallback member)
    assert.deepEqual(setOf("jelly_bean_taster_subsystem_test.svh"), ["777"]);
    assert.deepEqual(setOf("short_test.svh"), ["333"]);
    assert.deepEqual(holding(333), ["short_test.svh"], "a later test's count is that test's");
    for (const seq of ["jb1_seq.svh", "jb2_seq.svh"]) {
      assert.match(code(r.dir, seq), /uvm_config_db#\(int unsigned\)::get\(null, get_full_name\(\), "num_items", count\)/, seq);
    }
    // the library-sequence test: no `set`; a count written there by hand is refused,
    // the default written out is not — and the mutation says so first
    assert.deepEqual(setOf("lib_test.svh"), []);
    const byHand = (n) => {
      const doc = parseYaml(two);
      doc.tests[2].num_items = n;
      return refused(stringifyYaml(doc));
    };
    const counted = byHand(555);
    assert.notEqual(counted.status, 0, `quick-uvm ${GEN} takes num_items next to a library sequence — itemsUnread's wall may go`);
    assert.match(counted.out, /num_items/, `refused for another reason:\n${counted.out}`);
    assert.equal(byHand(100).status, 0, "the default count written out should generate");
    assert.throws(() => ops.setTestField(two, "lib_test", "num_items", 555), /starts no default sequence/);
    console.log("  ok    candy: each test's num_items is what its default sequences send (set in the test, read by the sequences); one next to a library sequence is refused, by the generator and by the mutation");
    // a test whose declared virtual sequence starts library sequences only: no
    // default sequence runs in it — the same refusal, the same note
    const v = sub.vseq;
    assert.throws(() => ops.setTestField(v, "recipe_test", "num_items", 333), /starts no default sequence \(it has `vseq`\)/);
    const vh = parseYaml(v);
    vh.tests.find((t) => t.name === "recipe_test").num_items = 333;
    const rvh = refused(stringifyYaml(vh));
    assert.notEqual(rvh.status, 0, `quick-uvm ${GEN} takes num_items next to an all-library vseq`);
    assert.match(rvh.out, /num_items/);
    const vcfg = ops.parseQuvm(v);
    assert.equal(vcfg.tests[1].name, "recipe_test");
    assert.equal(ops.testItemsNote(vcfg, 1).kind, "library");
    const rv = refused(v);
    assert.equal(rv.status, 0, `the recipe bench should generate:\n${rv.out}`);
    const vfiles = readdirSync(join(rv.dir, "tb")).filter((f) => /\.svh?$/.test(f));
    const vseqFile = vfiles.find((f) => /\bclass recipe_vseq\b/.test(code(rv.dir, f)));
    assert.ok(vseqFile, "no generated class recipe_vseq");
    const body = code(rv.dir, vseqFile);
    assert.match(body, /\btwo_beans\b/, `${vseqFile} does not start two_beans`);
    assert.match(body, /\bthree_beans\b/, `${vseqFile} does not start three_beans`);
    assert.doesNotMatch(body, /\bjb[12]_seq\b/, `${vseqFile} starts a default sequence`);
    // ...and the test starts that virtual sequence, nothing else (a replicated
    // agent's path would fork the default sequences instead — review of D32)
    const testFile = code(rv.dir, "recipe_test.svh");
    assert.match(testFile, /\brecipe_vseq\b[\s\S]*\.start\(/, "recipe_test.svh does not start recipe_vseq");
    assert.doesNotMatch(testFile, /\bjb[12]_seq\b/, "recipe_test.svh starts a default sequence");
    console.log("  ok    candy: a virtual sequence of library sequences only starts no default sequence — its test's num_items is refused, by the generator and by the mutation");
  }
  // (b) the rules the editor's lists are built from: each is a refusal of the generator
  const wall = (label, text, re) => {
    const r = refused(text);
    assert.notEqual(r.status, 0, `${label}: expected the generator to refuse it`);
    assert.match(r.out, re, `${label}: refused for another reason:\n${r.out}`);
  };
  const lib = taster.sequences;
  wall("incrementing over an enum field",
    lib.replace("- { name: one_bean, count: 1 }", "- { name: one_bean, kind: incrementing, field: flavor }"),
    /enum\/typed\/composite/);
  assert.throws(() => ops.setAgentSequenceField(lib, "jb", "one_bean", "kind", "incrementing", { field: "flavor" }),
    /cannot be stepped/);
  assert.deepEqual(ops.incrementableFields(ops.parseQuvm(lib).agents[0]), ["sugar_free", "sour"]);
  wall("a nested sequence as a step",
    lib.replace("- { name: one_bean, count: 1 }", "- { name: one_bean, kind: nested, steps: [ gift_box ] }"),
    /itself nested/);
  assert.throws(() => ops.setAgentSequenceField(lib, "jb", "one_bean", "kind", "nested", { steps: ["gift_box"] }),
    /not a plain sequence/);
  wall("a test with a sequence AND a vseq",
    sub.final.replace("- { name: recipe_test, vseq: recipe_vseq }",
      "- { name: recipe_test, vseq: recipe_vseq, sequence: { agent: jb1, name: two_beans } }"),
    /not both/);
  assert.equal(
    ops.parseQuvm(ops.setTestSequence(sub.final, "recipe_test", { agent: "jb1", name: "two_beans" }))
      .tests.find((x) => x.name === "recipe_test").vseq,
    undefined, "selecting a sequence must drop the test's vseq");
  wall("a count override on a nested sequence",
    taster.final.replace("sequence: { agent: jb, name: gift_box }", "sequence: { agent: jb, name: gift_box, count: 2 }"),
    /no item count to override/);
  assert.throws(() => ops.setTestSequence(taster.final, "gift_box_test", { agent: "jb", name: "gift_box", count: 2 }),
    /no item count/);
  wall("a selector on a passive agent", ops.setAgentActive(taster.final, "jb", false), /passive agent/);
  // removing a sequence leaves a bench that still generates (the cascade is complete)
  generate("candy_taster_seq_removed", ops.removeAgentSequence(taster.final, "jb", "same_flavor_run"), ["one_bean.svh"]);
  generate("candy_subsystem_seq_removed", ops.removeAgentSequence(sub.final, "jb1", "two_beans"), ["three_beans.svh"]);
  console.log("  ok    candy: the sequence editor's rules are the generator's (5 refusals); a removed sequence leaves a bench that generates");

  // (c) the C predictor: the bench's only scoreboard, or refused — by both
  assert.throws(() => ops.setScoreboardField(sub.final, "taste2_sb", "reference_model.language", "c"),
    /only scoreboard/);
  wall("a C predictor on a bench with two scoreboards",
    sub.final.replace("- { name: taste2_sb, source: jb2 }",
      "- { name: taste2_sb, source: jb2, reference_model: { language: c } }"),
    /SOLE scoreboard/);
  assert.equal(ops.cPredictorBlocker(ops.parseQuvm(taster.final), "taste_sb"), null);
  console.log("  ok    candy: a C predictor on a two-scoreboard bench is refused by the mutation and by the generator");

  // (c2) the same walls reached from OUTSIDE the scoreboard: the bench stops being
  //      the one shape a C predictor is generated on, by an edit of an agent, a
  //      pin or the composition. Each leg: the mutation refuses the edit, and the
  //      text it would have written is given to the generator — which refuses it
  //      for the C predictor's own reason. A generator
  //      that accepts a shape prints another line: that wall of `cPredictorBlocker`
  //      may then go. The shapes that are NOT walls are held the other way round:
  //      the mutation writes them and the generator must produce the `.c` file.
  {
    const dutC = { module: "cbox", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false };
    const agentA = { name: "a", inputs: [{ name: "x", width: 8 }], outputs: [{ name: "y", width: 8 }] };
    const agentB = { name: "b", inputs: [{ name: "bx", width: 8 }], outputs: [{ name: "by", width: 8 }] };
    const dutOnly = ops.setDut(ops.newConfigText("cbox"), dutC);
    /** agent a (and b), the scoreboard sb1 on `on`, predicting in SystemVerilog */
    const svBench = (second, on) => {
      let t = ops.createAgent(dutOnly, agentA);
      if (second) {
        t = ops.createAgent(t, agentB);
      }
      return ops.addScoreboard(t, { name: "sb1", source: on });
    };
    /** the Predictor row, by hand: a broken shape cannot be written by the mutation */
    const inC = (text) => {
      const out = text.replace(/\{ name: sb1, source: ([\w.]+)((?:, monitor: [\w.]+)?) \}/,
        "{ name: sb1, source: $1$2, reference_model: { language: c } }");
      assert.notEqual(out, text, "the hand-written C predictor was not applied");
      return out;
    };
    const toC = (text) => ops.setScoreboardField(text, "sb1", "reference_model.language", "c");
    const refusedWith = (text, files) => {
      const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-candy-cwall-"));
      writeFileSync(join(d, "b.quickuvm.yaml"), text);
      for (const [f, body] of Object.entries(files)) {
        writeFileSync(join(d, f), body);
      }
      const r = quickUvm(["generate", "-c", join(d, "b.quickuvm.yaml"), "-o", join(d, "tb")], d);
      return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), dir: d };
    };
    const cFiles = (dir) =>
      existsSync(join(dir, "tb")) ? listFiles(join(dir, "tb")).filter((f) => f.endsWith(".c")) : [];
    /** a wall: refused by the mutation AND by the generator. (Asserted, not
     *  reported: a bridge written for a field it cannot carry exits 0.) */
    const cWall = (label, mutate, shape, re, files = {}, said = /predicts in C/) => {
      assert.throws(mutate, said, `${label}: the mutation should refuse it`);
      const r = refusedWith(shape, files);
      assert.notEqual(r.status, 0, `${label}: quick-uvm generates it now — read the bridge; if it is right, this wall of cPredictorBlocker goes`);
      assert.match(r.out, re, `${label}: refused for another reason:\n${r.out}`);
    };
    /** not a wall: written by the mutation, generated with the bridge's .c file */
    const cLegal = (label, text, files = {}) => {
      const r = refusedWith(text, files);
      assert.equal(r.status, 0,
        `${label}: quick-uvm refuses it now — cPredictorBlocker (src/quickuvm.ts) needs this wall:\n${r.out.slice(-600)}`);
      assert.equal(cFiles(r.dir).length, 1, `${label}: generated without the C bridge's file`);
    };
    const WIDE = /marshals <=64-bit SCALARS/;
    const one = svBench(false, "a");
    cLegal("the base: one agent, its only scoreboard in C", toC(one));

    // a field of the scoreboard's SOURCE agent wider than 64 bits — by each
    // gesture that makes one. (The bridge marshals the source agent's fields
    // since quick-uvm 1.6.0, QuickUVM#137; before, the FIRST agent's.)
    cWall("a 65-bit field (the width)",
      () => ops.setAgentPortWidth(toC(one), "a", "x", 65),
      inC(ops.setAgentPortWidth(one, "a", "x", 65)), WIDE);
    const widePin = { inputs: [], outputs: [], inouts: [{ name: "io", width: 65 }] };
    cWall("a 65-bit pin added to the agent",
      () => ops.addAgentPorts(toC(one), "a", widePin),
      inC(ops.addAgentPorts(one, "a", widePin)), WIDE);
    const noAgent = `${dutOnly}analysis:\n  scoreboards:\n    - { name: sb1, source: a, reference_model: { language: c } }\n`;
    const wideA = { name: "a", inputs: [{ name: "x", width: 65 }], outputs: [] };
    cWall("the scoreboard's agent created with a 65-bit field",
      () => ops.createAgent(noAgent, wideA),
      inC(ops.addScoreboard(ops.createAgent(dutOnly, wideA), { name: "sb1", source: "a" })), WIDE);
    // ... on the SECOND agent when that is the source — and then the first
    // agent may be as wide as it likes, and may go
    const onSecond = svBench(true, "b");
    cWall("a 65-bit field on the second agent, the scoreboard's own source",
      () => ops.setAgentPortWidth(toC(onSecond), "b", "bx", 65),
      inC(ops.setAgentPortWidth(onSecond, "b", "bx", 65)), WIDE);
    const wideFirst = ops.setAgentPortWidth(toC(onSecond), "a", "x", 65);
    cWall("the scoreboard's source moved to the agent with the 65-bit field",
      () => ops.setScoreboardField(wideFirst, "sb1", "source", "a"),
      wideFirst.replace("source: b", "source: a"), WIDE);
    cLegal("a 65-bit field on the FIRST agent, the scoreboard on the second", wideFirst);
    cLegal("the wide first agent removed in front of the source", ops.removeAgent(wideFirst, "a"));

    // a replicated agent
    cWall("replicas on the agent",
      () => ops.setAgentField(toC(one), "a", "replicas", 2),
      inC(ops.setAgentField(one, "a", "replicas", 2)), /not supported with `instances`\/`replicas`/);

    // a composition: no scoreboard of one predicts in C, single-stream or two-stream
    const blockOf = (name, agent, active) => [
      `project: {name: ${name}}`,
      `dut: {name: ${name}, clock: clk, reset: "", combinational: true}`,
      "agents:",
      `  - name: ${agent}`,
      `    interface: ${agent}_if`,
      `    sequence_item: ${agent}_item`,
      ...(active ? [] : ["    active: false"]),
      "    ports:",
      "      inputs: [{name: din, width: 8}]",
      "      outputs: [{name: dout, width: 8, randomize: false}]",
      "",
    ].join("\n");
    const blocks = {
      "producer.quickuvm.yaml": blockOf("producer", "prod_agent", true),
      "consumer.quickuvm.yaml": blockOf("consumer", "cons_agent", false),
    };
    const subs = [
      { name: "p1", config: "producer.quickuvm.yaml", params: {} },
      { name: "c1", config: "consumer.quickuvm.yaml", params: {} },
    ];
    let shell = ops.setDut(ops.newConfigText("sys_top"), {
      module: "sys_top", clock: "clk", reset: null, resetActiveLow: false, combinational: true,
    });
    shell = ops.createAgent(shell, { name: "topcmd", inputs: [{ name: "z", width: 8 }], outputs: [] });
    const leafSb = ops.addScoreboard(shell, { name: "sb1", source: "topcmd" });
    const compose = (t) => ops.addConnections(ops.createSubenvs(t, subs), [{ from: "p1.dout", to: "c1.din" }]);
    cLegal("the bench before it is composed: a boundary agent, its scoreboard in C", toC(leafSb), blocks);
    // (the composition's own wall answers: a single-stream scoreboard, in C or
    // not, is not composed — scenario 21; the shape is written around it)
    cWall("subenvs under a C scoreboard",
      () => ops.createSubenvs(toC(leafSb), subs),
      inC(aroundComposition(compose(shell), (t) => ops.addScoreboard(t, { name: "sb1", source: "topcmd" }))),
      /composition scoreboard/, blocks,
      /single-stream scoreboard "sb1".*with a C predictor/);
    const cross = ops.addScoreboard(compose(shell), { name: "sb1", source: "p1.prod_agent", monitor: "c1.cons_agent" });
    assert.equal(refusedWith(cross, blocks).status, 0, "the composition with a SystemVerilog cross-block scoreboard should generate");
    cWall("a cross-block scoreboard in C",
      () => ops.setScoreboardField(cross, "sb1", "reference_model.language", "c"),
      inC(cross), /reference_model are not supported on a composition scoreboard/, blocks,
      /scoreboard "sb1" with a C predictor/);

    // what is NOT a wall: the mutations write it, the generator makes the bridge
    cLegal("a user type on a field", ops.setAgentPortField(toC(one), "a", "x", "type", "my_t"));
    cLegal("an enum on a field", ops.setAgentPortField(toC(one), "a", "x", "enum", { P: 0, Q: 1 }));
    cLegal("a second agent with a 65-bit field",
      ops.createAgent(toC(one), { name: "b", inputs: [{ name: "bx", width: 65 }], outputs: [] }));
    cLegal("a 65-bit field on the second agent, the scoreboard on the first",
      ops.setAgentPortWidth(toC(svBench(true, "a")), "b", "bx", 65));
    cLegal("a selftest",
      ops.setBenchField(ops.setBenchField(toC(one), "layout", "packaged"), "kind", "selftest"));

    console.log("  ok    candy: a C predictor's walls outside the scoreboard (a wide field of the SOURCE agent by 5 gestures, replicas, a composition x2) are refused by the mutations and by the generator; type, enum, a wide agent the scoreboard does not read (first or second) and a selftest generate");
  }

  // (d) review: what a gesture ELSEWHERE can break is the generator's refusal too
  //     (the `sequence-unusable` finding reports each before a generate)
  // (on the bench before its `analysis:` block: a replicated agent with declared
  // coverage is refused for that first)
  wall("a selector on a replicated agent",
    ops.setAgentField(
      ops.setTestSequence(ops.addTest(taster.sequences, "run_one"), "run_one", { agent: "jb", name: "one_bean" }),
      "jb", "replicas", 2),
    /multi-instance agent/);
  wall("an incrementing sequence whose field got a constraint",
    ops.setAgentPortField(
      ops.addAgentSequence(taster.final, "jb", { name: "walk", kind: "incrementing", field: "sour" }),
      "jb", "sour", "constraint", "sour == 1"),
    /per-field constraint/);
  wall("a virtual-sequence step on an agent made passive", ops.setAgentActive(sub.final, "jb2", false), /passive agent/);
  // an agent named so that one of its classes is a library sequence's: one file
  // for two definitions, refused by the generator and by the mutations
  assert.throws(() => ops.renameAgent(sub.sequences.replace("name: two_beans", "name: front_seq"), "jb2", "front"),
    /would generate a class "front_seq"/);
  wall("an agent whose default sequence is a library sequence's name",
    sub.sequences
      .replace("name: two_beans", "name: front_seq")
      .replace(/\bjb2\b/g, "front")
      .replace(/\bjb2_/g, "front_"),
    /Two generated files are named 'front_seq\.svh'/);
  console.log("  ok    candy: an agent whose default sequence is a library sequence's name is refused by the generator and by the mutations");

  // (second review) a rename carries the agent's DEFAULT sequence in the steps of a
  // virtual sequence — left with the old name, the generator refuses the step
  {
    const dflt = ops.addVirtualSequence(sub.agents, {
      name: "both", mode: "parallel",
      steps: [{ agent: "jb1", sequence: "jb1_seq" }, { agent: "jb2", sequence: "jb2_seq" }],
    });
    wall("a step that names the default sequence of the agent's OLD name",
      dflt.replace(/\bjb2\b(?!_seq)/g, "second").replace(/\bjb2_(?!seq\b)/g, "second_"),
      /not a library sequence of agent 'second'/);
    generate("candy_renamed_agent", ops.renameAgent(dflt, "jb2", "second"), ["second_seq.svh", "both.svh"]);
    // the generated register test is `class reg_test`: a test of that name is a
    // second class of it — refused by "Add test…" and by the generator on a RAL bench
    assert.throws(() => ops.addTest(reg.final, "reg_test"), /register model/);
    const regTwice = reg.final.replace("- { name: recipe_reg_test }", "- { name: reg_test }");
    assert.notEqual(regTwice, reg.final, "the hand-written test name was not applied");
    wall("a test named reg_test on a bench with a register model", regTwice,
      /'reg_test' .* is also the name of a class the register model generates/);
    console.log("  ok    candy: a renamed agent's default sequence follows it into the virtual sequences (the bench generates); a test named reg_test is refused on a RAL bench, by the mutation and by the generator");
  }

  // (e) the C predictor over a bench that is ALREADY generated (part 1, step 10):
  //     quick-uvm will not drop the `prediction_logic` section of the existing
  //     file when the user wrote in it — step 9's rule, which the reader of the
  //     part has written there — and the extension passes no --allow-drop, so
  //     "Generate testbench" fails until that file is removed, which is what the
  //     step says. A section never edited is replaced (quick-uvm 1.4.0,
  //     QuickUVM#139 records what was generated; #135; 1.3.0 refused that too):
  //     both are asked, and the step's parenthesis says so.
  {
    const seam = candy
      .taggedSeams(readFileSync("docs/tutorial-candy-lovers-1-taster.md", "utf8"))
      .find((s) => s.file === "jelly_bean_taster_reference_model.svh" && s.section === "prediction_logic");
    assert.ok(seam, "part 1 shows no rule for the prediction_logic section (step 9)");
    const switchToC = (edited) => {
      const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-candy-regen-"));
      const cfgFile = join(d, "b.quickuvm.yaml");
      const gen = () => quickUvm(["generate", "-c", cfgFile, "-o", join(d, "tb")], d);
      writeFileSync(cfgFile, taster.final);
      assert.equal(gen().status, 0);
      const svh = join(d, "tb", "jelly_bean_taster_reference_model.svh");
      if (edited) {
        writeFileSync(svh, candy.applySeam(readFileSync(svh, "utf8"), seam));
      }
      writeFileSync(cfgFile, taster.cmodel);
      const over = gen();
      const out = (over.stdout ?? "") + (over.stderr ?? "");
      return { refused: over.status !== 0, out, svh, gen, c: () => existsSync(join(d, "tb", "jelly_bean_taster_reference_model.c")) };
    };
    // the step's case: the rule of step 9 is in the section
    const mine = switchToC(true);
    assert.ok(mine.refused, "the switch to C over step 9's rule generated: the rule is lost — re-read the step's warning");
    assert.match(mine.out, /prediction_logic[\s\S]*no home|allow-drop/, "the regeneration failed for another reason");
    rmSync(mine.svh);
    const again = mine.gen();
    assert.equal(again.status, 0, `after removing the file the bench should generate:\n${again.stdout}${again.stderr}`);
    assert.ok(mine.c());
    // a section never edited: the parenthesis of the step
    const untouched = switchToC(false);
    assert.ok(!untouched.refused, `quick-uvm ${GEN} refuses the switch over a section never edited — part 1 says it is replaced:\n${untouched.out.slice(-600)}`);
    assert.ok(untouched.c(), "the switch to C wrote no .c file");
    console.log(`  ok    candy 1: on quick-uvm ${GEN} switching the predictor to C over a generated bench is refused while step 9's rule is in the section (without the old file it generates), and goes through over a section never edited`);
  }
}

// --- scenario 19 (Nov 2026; Dec 2026): THE ONLY SCOREBOARD ON AN AGENT THAT IS
// NOT THE FIRST (QuickUVM#137). Up to quick-uvm 1.5.0 a sole single-stream
// scoreboard was typed with the FIRST agent's item while the environment
// connected the agent `source` names: exit 0, and the bench did not elaborate
// (Xcelium: *E,TYCMPAT). The extension reported it (`sb-source-not-first`) and
// offered to reorder the agents. quick-uvm 1.6.0 types it with its source, and
// the finding and its repair are gone — which is right only while this holds.
// No simulator runs here: the leg reads what a simulator would trip on, the
// item the predictor is typed with against the agent the environment connects.
{
  const dut = { module: "cbox", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false };
  let two = ops.setDut(ops.newConfigText("cbox"), dut);
  two = ops.createAgent(two, { name: "a", inputs: [{ name: "ax", width: 4 }], outputs: [{ name: "ay", width: 4 }] });
  two = ops.createAgent(two, { name: "b", inputs: [{ name: "bx", width: 12 }], outputs: [{ name: "by", width: 12 }] });
  /** {item the predictor is typed with, agent whose port the env connects to the scoreboard} */
  const typing = (label, text, sb = "sb1", files = null) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-sbfirst-"));
    if (files) {
      cpSync(files, join(d, "vip"), { recursive: true });
    }
    writeFileSync(join(d, "b.quickuvm.yaml"), text);
    const r = quickUvm(["generate", "-c", join(d, "b.quickuvm.yaml"), "-o", join(d, "tb")], d);
    assert.equal(r.status, 0, `${label}: should generate:\n${(r.stdout ?? "") + (r.stderr ?? "")}`);
    const all = listFiles(join(d, "tb"));
    const read = (re) => {
      const f = all.find((p) => re.test(basename(p)));
      assert.ok(f, `${label}: no generated file matches ${re}`);
      return readFileSync(f, "utf8");
    };
    const item = /uvm_subscriber\s*#\((\w+)\)/.exec(read(/^cbox_predictor\.svh$/))?.[1];
    const agent = new RegExp(`(\\w+)_agnt\\.ap\\.connect\\(${sb}\\.axp\\)`).exec(read(/^cbox_env\.svh$/))?.[1];
    assert.ok(item && agent, `${label}: the predictor's type or the env's connection was not found`);
    return { item, agent };
  };
  assert.deepEqual(typing("on the first agent", ops.addScoreboard(two, { name: "sb1", source: "a" })),
    { item: "a_seq_item", agent: "a" });
  const onB = ops.addScoreboard(two, { name: "sb1", source: "b" });
  assert.deepEqual(typing("on the second agent", onB), { item: "b_seq_item", agent: "b" },
    "the only scoreboard should be typed with its SOURCE agent's item — if not, QuickUVM#137 is back and the extension no longer reports it");
  // an unnamed entry is the scoreboard `sbd`
  const unnamed = onB.replace("{ name: sb1, source: b }", "{ source: b }");
  assert.notEqual(unnamed, onB, "the unnamed scoreboard was not written");
  assert.deepEqual(typing("unnamed, on the second agent", unnamed, "sbd"), { item: "b_seq_item", agent: "b" });
  // the packaged layout
  assert.deepEqual(typing("packaged, on the second agent", ops.setBenchField(onB, "layout", "packaged")),
    { item: "b_seq_item", agent: "b" });
  // nothing is reported about it
  console.log("  ok    the only scoreboard on the second agent is typed with its source agent's item and connected to it (flat, packaged, unnamed): no finding, no reordering");

  // a VIP agent first: the local agent's item, not the VIP's
  {
    let vip = ops.setDut(ops.newConfigText("iovip"), { ...dut, module: "iovip" });
    vip = ops.createAgent(vip, { name: "io", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "dout", width: 8 }] });
    vip = ops.setBenchField(ops.setBenchField(vip, "layout", "packaged"), "kind", "vip");
    for (const tname of ops.parseQuvm(vip).tests.map((x) => x.name)) {
      vip = ops.removeTest(vip, tname);
    }
    const vd = mkdtempSync(join(tmpdir(), "quickuvm-e2e-sbfirst-vip-"));
    writeFileSync(join(vd, "b.quickuvm.yaml"), vip);
    const v = quickUvm(["generate", "-c", join(vd, "b.quickuvm.yaml"), "-o", join(vd, "tb")], vd);
    assert.equal(v.status, 0, `the VIP should generate:\n${(v.stdout ?? "") + (v.stderr ?? "")}`);
    const manifest = listFiles(join(vd, "tb")).find((f) => f.endsWith(".qvip"));
    assert.ok(manifest, "the VIP emitted no manifest");
    let bench = ops.addVipAgent(ops.setDut(ops.newConfigText("cbox"), dut), "io", "vip/" + basename(manifest));
    bench = ops.createAgent(bench, { name: "b", inputs: [{ name: "bx", width: 12 }], outputs: [{ name: "by", width: 12 }] });
    bench = ops.addScoreboard(bench, { name: "sb1", source: "b" });
    assert.deepEqual(typing("a VIP agent first", bench, "sb1", join(vd, "tb")), { item: "b_seq_item", agent: "b" });
    console.log("  ok    with a VIP agent first, the only scoreboard is typed with its source agent's item (the local agent's), not the VIP's");
  }
}

// --- scenario 20 (Nov 2026; Dec 2026): TWO AGENTS THAT NAME ONE INTERFACE /
// SEQUENCE ITEM (QuickUVM#138). Up to quick-uvm 1.5.0 the generator wrote one
// file per name — the second agent's over the first's — and exited 0; the bench
// did not compile. quick-uvm 1.6.0 refuses the configuration, names compared
// without letter case on every platform. The `agent-name-shared` finding says
// so before a generate; its repair (`giveAgentOwnNames`) and the walls of
// `createAgent` / `renameAgent` are held here against the generator.
{
  const dut = { module: "cbox", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false };
  let two = ops.setDut(ops.newConfigText("cbox"), dut);
  two = ops.createAgent(two, { name: "a", inputs: [{ name: "ax", width: 4 }], outputs: [{ name: "ay", width: 4 }] });
  two = ops.createAgent(two, { name: "b", inputs: [{ name: "bx", width: 12 }], outputs: [{ name: "by", width: 12 }] });
  const gen = (text) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-names-"));
    writeFileSync(join(d, "b.quickuvm.yaml"), text);
    const r = quickUvm(["generate", "-c", join(d, "b.quickuvm.yaml"), "-o", join(d, "tb")], d);
    const files = r.status === 0 ? listFiles(join(d, "tb")).map((f) => basename(f)) : [];
    const out = (r.stdout ?? "") + (r.stderr ?? "");
    // a refused first run leaves no folder behind: asked of every refusal below
    assert.ok(r.status === 0 || !existsSync(join(d, "tb")), `the refused run wrote an output folder:\n${out.slice(-400)}`);
    return { status: r.status, out, files };
  };
  const hand = (from, to) => {
    const out = two.replace(from, to);
    assert.notEqual(out, two, `${from} was not found in the bench`);
    return out;
  };
  const shared = (text) => ops.sharedAgentNames(ops.parseQuvm(text)).map((x) => `${x.agent}.${x.field}=${x.name}`);
  // the control: what the gestures write has a file per agent and no backup
  const control = gen(two);
  assert.equal(control.status, 0, control.out.slice(-400));
  assert.deepEqual(control.files.filter((f) => f.includes(".bak")), []);
  assert.deepEqual(shared(two), []);

  for (const [label, text, file, finding] of [
    ["one sequence item", hand("sequence_item: b_seq_item", "sequence_item: a_seq_item"), "a_seq_item.svh", "b.sequence_item=a_seq_item"],
    ["one interface", hand("interface: b_if", "interface: a_if"), "a_if.sv", "b.interface=a_if"],
  ]) {
    assert.deepEqual(shared(text), [finding], label);
    const r = gen(text);
    assert.notEqual(r.status, 0, `${label}: expected the generator to refuse it`);
    assert.match(r.out, new RegExp(`Two generated files are named '${file.replace(".", "\\.")}'`),
      `${label}: refused for another reason:\n${r.out.slice(-500)}`);
    // the repair: names of its own, a file each, no backup, nothing reported
    const repaired = ops.giveAgentOwnNames(text, "b");
    assert.deepEqual(shared(repaired), [], label);
    assert.equal(repaired, two, `${label}: the repair gives back what createAgent wrote`);
  }
  // read per KIND: an item named like the other agent's interface is two files
  const cross = hand("sequence_item: a_seq_item", "sequence_item: b_if");
  assert.deepEqual(shared(cross), []);
  const cr = gen(cross);
  assert.equal(cr.status, 0, `an item named like another agent's interface should generate:\n${cr.out.slice(-400)}`);
  assert.deepEqual(cr.files.filter((f) => f.includes(".bak")), [], "a class and an interface of one name are two files");
  assert.ok(cr.files.includes("b_if.svh") && cr.files.includes("b_if.sv"));
  // the walls: a new agent, a renamed one, cannot take names another agent has by hand
  const taken = hand("interface: b_if", "interface: c_if");
  assert.throws(() => ops.createAgent(taken, { name: "c", inputs: [{ name: "cx", width: 2 }], outputs: [] }),
    /agent "b" already names the interface "c_if"/);
  assert.throws(() => ops.renameAgent(taken, "a", "c"), /agent "b" already names the interface "c_if"/);
  // NOT read by the extension, and refused by the generator all the same: an
  // item named like one of the other agent's classes
  const classy = hand("sequence_item: b_seq_item", "sequence_item: a_driver");
  assert.deepEqual(shared(classy), []);
  const cl = gen(classy);
  assert.notEqual(cl.status, 0, "an item named like another agent's driver: expected the generator to refuse it");
  assert.match(cl.out, /Two generated files are named 'a_driver\.svh'/, cl.out.slice(-500));
  console.log(`  ok    two agents that name one sequence item / one interface are refused by the generator, nothing written (QuickUVM#138) — sharedAgentNames reports both, giveAgentOwnNames repairs them, createAgent / renameAgent refuse a taken name; an item named like another agent's interface is two files and is left alone`);

  // the repair must not trade one clash for another: with a probe named
  // `b_if` the name it would write is refused by the generator itself, so
  // `ownNamesBlocker` refuses first (and the finding then offers no fix)
  const probed = `${hand("interface: b_if", "interface: a_if")}probes:\n  - { name: b_if, path: u.x, width: 1 }\n`;
  assert.match(ops.ownNamesBlocker(ops.parseQuvm(probed), "b"), /already a probe/);
  assert.throws(() => ops.giveAgentOwnNames(probed, "b"), /already a probe/);
  const written = gen(`${two}probes:\n  - { name: b_if, path: u.x, width: 1 }\n`);
  if (written.status !== 0) {
    assert.match(written.out, /probe 'b_if' collides/, written.out.slice(-400));
    console.log("  ok    giveAgentOwnNames refuses the name a probe has (the generator refuses that bench: \"probe 'b_if' collides with agent 'b' interface\")");
  } else {
    console.log("  ok    quick-uvm now GENERATES an interface named like a probe (changed upstream) — that line of ownNamesBlocker refuses for nothing");
  }

  // letter case: names that differ only by it are ONE file where the file
  // system ignores case, and a configuration travels — refused on every platform
  const cased = hand("interface: b_if", "interface: A_if");
  assert.deepEqual(ops.sharedAgentNames(ops.parseQuvm(cased)).map((x) => [x.field, x.name, x.otherName, x.caseOnly]),
    [["interface", "A_if", "a_if", true]]);
  const cr2 = gen(cased);
  assert.notEqual(cr2.status, 0, `interfaces a_if and A_if: expected the generator to refuse them on ${process.platform}`);
  assert.match(cr2.out, /one file wherever letter case is not told\s+apart/, cr2.out.slice(-500));
  // ... and the agents' own names (a and A, each with an interface and an item of its own)
  const casedAgents = hand("  - name: b\n", "  - name: A\n");
  assert.deepEqual(ops.sharedAgentNames(ops.parseQuvm(casedAgents)).map((x) => [x.field, x.caseOnly]), [["name", true]]);
  const cr3 = gen(casedAgents);
  assert.notEqual(cr3.status, 0, `agents a and A: expected the generator to refuse them on ${process.platform}`);
  assert.match(cr3.out, /letter case/, cr3.out.slice(-500));
  // two VIP references whose names differ only by case: each VIP's files are its
  // own, the generator takes the bench, and nothing is reported; next to a LOCAL
  // agent of that name it refuses, and the finding says so
  {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-vipcase-"));
    const vipOf = (n) => {
      let v = ops.setDut(ops.newConfigText(`${n}vip`), { ...dut, module: `${n}vip` });
      v = ops.createAgent(v, { name: n, inputs: [{ name: `${n}_d`, width: 8 }], outputs: [{ name: `${n}_q`, width: 8 }] });
      v = ops.setBenchField(ops.setBenchField(v, "layout", "packaged"), "kind", "vip");
      for (const t of ops.parseQuvm(v).tests.map((x) => x.name)) {
        v = ops.removeTest(v, t);
      }
      const at = join(d, n === "io" ? "v1" : "v2");
      mkdirSync(at);
      writeFileSync(join(at, "b.quickuvm.yaml"), v);
      const g = quickUvm(["generate", "-c", join(at, "b.quickuvm.yaml"), "-o", join(at, "gen")], at);
      assert.equal(g.status, 0, `the VIP ${n} should generate:\n${(g.stdout ?? "") + (g.stderr ?? "")}`);
      const m = listFiles(join(at, "gen")).find((f) => f.endsWith(".qvip"));
      return `${basename(at)}/gen/${basename(m)}`;
    };
    const empty = ops.setDut(ops.newConfigText("cbox"), dut);
    const oneVip = ops.addVipAgent(empty, "io", vipOf("io"));
    const twoVips = ops.addVipAgent(oneVip, "Io", vipOf("Io"));
    const ask = (text, out) => {
      writeFileSync(join(d, "b.quickuvm.yaml"), text);
      const r = quickUvm(["generate", "-c", join(d, "b.quickuvm.yaml"), "-o", join(d, out)], d);
      return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
    };
    const v2 = ask(twoVips, "tb2");
    assert.equal(v2.status, 0, `two VIP references io / Io should generate:\n${v2.out.slice(-500)}`);
    assert.deepEqual(ops.sharedAgentNames(ops.parseQuvm(twoVips)), []);
    const mixed = ops.addVipAgent(ops.createAgent(empty, { name: "Io", inputs: [{ name: "bx", width: 4 }], outputs: [] }), "io", "v1/gen/" + basename(ops.parseQuvm(oneVip).agents[0].from_vip));
    assert.deepEqual(ops.sharedAgentNames(ops.parseQuvm(mixed)).map((x) => [x.field, x.caseOnly]), [["name", true]]);
    const mx = ask(mixed, "tb3");
    assert.notEqual(mx.status, 0, "a VIP reference io next to a local agent Io: expected the generator to refuse it");
    assert.match(mx.out, /is also a file of agent 'io', which this bench consumes by reference/, mx.out.slice(-500));
    console.log("  ok    two VIP references io / Io generate and are not reported; a VIP reference next to a local agent of that name is refused and reported");
  }
  console.log(`  ok    names that differ only by letter case (interfaces a_if / A_if, agents a / A) are refused by the generator on ${process.platform} too: the case-only finding is an error everywhere`);
}

// --- scenario 22 (Nov 2026): WHAT A REGENERATION DOES TO THE MARKED SECTIONS.
// quick-uvm 1.3.0 kept any marked section whose body differed from the freshly
// rendered one — and a body rendered for the PREVIOUS configuration differs
// exactly as a hand edit does: one agent, generate, a second agent, generate
// again, and tb_top still instantiated the DUT without the new agent's ports
// (exit 0). The extension checked every generation against a fresh one until
// quick-uvm 1.4.0 fixed it (arcadie-cracan/QuickUVM#139): the
// generator records what it generated in each section (`quickuvm_sections.json`),
// refreshes an untouched body, and keeps an edited one. This holds the facts the
// extension now relies on, with nothing of its own in between:
//   - an untouched body follows the configuration (tb_top connects a new agent),
//     what the user wrote is kept, and the bench is the one a fresh folder gets
//     apart from the user's files;
//   - a body the user touched is kept, and the generator says which;
//   - a change that removes a section (a second clock domain) goes through over
//     an untouched bench (1.3.0 refused it: "hand edits ... no home").
{
  const RECORD = "quickuvm_sections.json";
  const dut = { module: "cbox", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false };
  const agent = (text, n, w) =>
    ops.createAgent(text, { name: n, inputs: [{ name: `${n}x`, width: w }], outputs: [{ name: `${n}y`, width: w }] });
  const one = agent(ops.setDut(ops.newConfigText("cbox"), dut), "a", 4);
  const two = agent(one, "b", 12);
  const three = agent(two, "c", 3);

  /** one workspace: the configuration, `tb` beside it, generated in place as the host does */
  const workspace = () => {
    const ws = mkdtempSync(join(tmpdir(), "quickuvm-e2e-sections-"));
    const cfg = join(ws, "b.quickuvm.yaml");
    const tb = join(ws, "tb");
    const run = (out) => {
      const r = quickUvm(["generate", "-c", cfg, "-o", out], ws);
      return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
    };
    return {
      ws,
      tb,
      generate(text) {
        writeFileSync(cfg, text);
        return run("tb");
      },
      fresh(name) {
        const r = run(join(ws, name));
        assert.equal(r.status, 0, r.out.slice(-600));
        return join(ws, name);
      },
      read: (file) => readFileSync(join(tb, file), "utf8").replace(/\r\n/g, "\n"),
      section(file, section) {
        const m = new RegExp(`pragma quickuvm custom ${section} begin\\n([\\s\\S]*?)[ \\t]*(?://|#) pragma quickuvm custom ${section} end`).exec(
          this.read(file)
        );
        assert.ok(m, `no section ${section} in ${file}`);
        return m[1];
      },
      setBody(file, section, body) {
        const p = join(tb, file);
        const text = readFileSync(p, "utf8");
        const re = new RegExp(`(pragma quickuvm custom ${section} begin\\r?\\n)[\\s\\S]*?([ \\t]*(?://|#) pragma quickuvm custom ${section} end)`);
        assert.match(text, re, `no section ${section} in ${file}`);
        writeFileSync(p, text.replace(re, (_m, begin, end) => `${begin}${body}${end}`));
      },
    };
  };
  const rels = (dir) => listFiles(dir).map((p) => p.slice(dir.length + 1).replace(/\\/g, "/"));
  const lf = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
  /** the files of `tb` that are not what the fresh folder has */
  const unlike = (w, fresh) =>
    rels(fresh).filter((f) => f !== RECORD && lf(join(fresh, f)) !== lf(join(w.tb, f))).sort();

  // 1. one agent into an empty folder; the user writes the predictor and a hook;
  // a second agent, generated over the bench
  const w = workspace();
  let run = w.generate(one);
  assert.equal(run.status, 0, run.out.slice(-600));
  assert.ok(existsSync(join(w.tb, RECORD)), `quick-uvm ${GEN} writes no ${RECORD}: it predates QuickUVM#139, below the extension's minimum`);
  w.setBody("cbox_reference_model.svh", "prediction_logic", "  extr.ay = extr.ax;\n");
  w.setBody("a_driver.svh", "initialize_additional", "    // my reset values\n");
  run = w.generate(two);
  assert.equal(run.status, 0, run.out.slice(-600));
  assert.match(w.read("tb_top.sv"), /\.bx\(/, "the untouched DUT instance should connect the new agent");
  assert.equal(w.section("cbox_reference_model.svh", "prediction_logic"), "  extr.ay = extr.ax;\n", "the user's predictor should be kept");
  assert.equal(w.section("a_driver.svh", "initialize_additional"), "    // my reset values\n", "the user's hook should be kept");
  assert.deepEqual(unlike(w, w.fresh("fresh")), ["a_driver.svh", "cbox_reference_model.svh"],
    "apart from the user's two files the bench should be the one a fresh folder gets");
  console.log(`  ok    a second agent over an existing bench: quick-uvm ${GEN} refreshes the untouched DUT instance and stub, keeps the user's predictor and hook, and the bench is the one a fresh folder gets apart from those two files (QuickUVM#139)`);

  // 2. a body the user TOUCHED: one comment line in the DUT instance, then a
  // third agent — kept as written (without the new ports), and said
  w.setBody("tb_top.sv", "dut_connections", `${w.section("tb_top.sv", "dut_connections").replace(/[ \t]*\n?$/, "")}  // my note\n`);
  run = w.generate(three);
  assert.equal(run.status, 0, run.out.slice(-600));
  assert.match(w.read("tb_top.sv"), /\/\/ my note/, "the user's edit should be kept");
  assert.doesNotMatch(w.read("tb_top.sv"), /\.cx\(/, "an edited instance is the user's: kept as written");
  assert.match(run.out, /dut_connections/, `quick-uvm ${GEN} keeps the edited instance without saying so:\n${run.out.slice(-600)}`);
  console.log(`  ok    one comment typed into tb_top's DUT instance, then a third agent: quick-uvm ${GEN} keeps the instance as written and names the section in its output`);

  // 3. a change that REMOVES a section: a second clock domain over an untouched
  // bench (1.3.0: "hand edits ... no home", exit 1)
  const r = workspace();
  assert.equal(r.generate(two).status, 0);
  run = r.generate(ops.addClockDomain(two, "clk2"));
  assert.equal(run.status, 0, `a second clock domain over an untouched bench is refused:\n${run.out.slice(-600)}`);
  assert.match(r.read("tb_top.sv"), /\bclk2\b/);
  console.log(`  ok    a second clock domain over an untouched single-clock bench generates (1.3.0 refused it over its own reset generator)`);

  // 4. the design copied over the DUT stub is the user's (quick-uvm 1.6.0,
  // QuickUVM#136; before, every generation wrote the stub back over it): kept
  // as it is, no backup, and said. The tutorials' "copy the real RTL" no longer
  // has an order to keep.
  const k = workspace();
  assert.equal(k.generate(two).status, 0);
  const design = "// the real design\nmodule cbox (input logic clk, input logic rst_n);\nendmodule\n";
  writeFileSync(join(k.tb, "cbox.sv"), design);
  run = k.generate(three);
  assert.equal(run.status, 0, run.out.slice(-600));
  assert.equal(readFileSync(join(k.tb, "cbox.sv"), "utf8"), design, "the design copied over the stub should be left alone");
  assert.deepEqual(rels(k.tb).filter((f) => f.startsWith("cbox.sv.")), [], "no backup of a file that was not written");
  assert.match(run.out, /\[=\][^\n]*cbox\.sv/, `quick-uvm ${GEN} keeps the design without saying so:\n${run.out.slice(-600)}`);
  assert.match(k.read("tb_top.sv"), /\.cx\(/, "the rest of the bench should follow the configuration");
  console.log(`  ok    a design copied over the DUT stub is left alone by the next generation (no backup, listed as kept), and the rest of the bench follows the configuration`);

  // 5. a REFUSED generation writes nothing (quick-uvm 1.6.0; before, the files
  // rendered ahead of the refusal — the DUT's among them — were already
  // replaced): the predictor's section holds the user's code (leg 1), and a
  // switch to a C predictor has no place for it
  const snap = (dir) => Object.fromEntries(rels(dir).map((f) => [f, readFileSync(join(dir, f), "utf8")]));
  const before = snap(w.tb);
  const toC = ops.setScoreboardField(ops.addScoreboard(two, { name: "sbd", source: "a" }), "sbd", "reference_model.language", "c");
  run = w.generate(toC);
  assert.notEqual(run.status, 0, `the switch to C over a hand-written predictor should be refused:\n${run.out.slice(-600)}`);
  assert.match(run.out, /Nothing was written/, run.out.slice(-600));
  assert.deepEqual(snap(w.tb), before, "a refused generation changed the output folder");
  console.log(`  ok    a refused generation (a C predictor over a hand-written prediction_logic) leaves the output folder exactly as it was, and says so`);
}

// --- scenario 21 (Nov 2026): "CREATE SUBENV" ON A BENCH THAT IS MORE THAN A SHELL.
// The composition scenarios above start from an empty top. The gesture is also
// offered on an ordinary bench — a clocked DUT, agents, a scoreboard, coverage —
// and there the generator has two kinds of answer, both probed:
//   (1) a CLOCKED top is refused, with or without agents ("clock 'clk' is not
//       connected to the DUT": the subsystem's tb_top instantiates the blocks'
//       DUTs, never the top's). `createSubenvs` makes the top the combinational
//       shell a composition needs; the shape it wrote before (the clock kept on
//       a top with agents) is held here as a mutation proof.
//   (2) what the top has and a composition cannot — coverage, a single-stream or
//       customised scoreboard, a probe, a regression, a register model, clock /
//       reset lists, a responder, replicas, parameters, `kind: vip`. The mutation
//       refuses to MAKE the composition and names them (`compositionBlockers`);
//       each is asked of the generator, and a generator that accepts one prints
//       another line — that wall may then go.
{
  const blockOf = (name, agent, active) => [
    `project: {name: ${name}}`,
    `dut: {name: ${name}, clock: clk, reset: "", combinational: true}`,
    "agents:",
    `  - name: ${agent}`,
    `    interface: ${agent}_if`,
    `    sequence_item: ${agent}_item`,
    ...(active ? [] : ["    active: false"]),
    "    ports:",
    "      inputs: [{name: din, width: 8}]",
    "      outputs: [{name: dout, width: 8, randomize: false}]",
    "",
  ].join("\n");
  const blocks = {
    "producer.quickuvm.yaml": blockOf("producer", "prod_agent", true),
    "consumer.quickuvm.yaml": blockOf("consumer", "cons_agent", false),
  };
  const subs = [
    { name: "p1", config: "producer.quickuvm.yaml", params: {} },
    { name: "c1", config: "consumer.quickuvm.yaml", params: {} },
  ];
  const wire = (t) => ops.addConnections(t, [{ from: "p1.dout", to: "c1.din" }]);
  /** a hand edit that must apply */
  const byHand = (text, from, to) => {
    const out = text.replace(from, to);
    assert.notEqual(out, text, `the hand edit did not apply: ${from}`);
    return out;
  };
  const ask = (text) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-shell-"));
    writeFileSync(join(d, "sys_top.quickuvm.yaml"), text);
    for (const [f, body] of Object.entries(blocks)) {
      writeFileSync(join(d, f), body);
    }
    const r = quickUvm(["generate", "-c", join(d, "sys_top.quickuvm.yaml"), "-o", join(d, "tb")], d);
    return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
  };

  // the ordinary bench: a clocked DUT with its reset (driven by the top), two agents
  let bench = ops.setDut(ops.newConfigText("sys_top"), {
    module: "sys_top", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false,
  });
  bench = ops.createAgent(bench, { name: "cmd", inputs: [{ name: "x", width: 8 }], outputs: [] });
  bench = ops.createAgent(bench, {
    name: "rsp", inputs: [{ name: "r", width: 8 }], outputs: [{ name: "y", width: 8 }, { name: "v", width: 1 }],
  });
  generate("shell_before", bench, ["tb_top.sv"]);

  // (1) composed: a shell, the agents kept as boundary agents — it generates
  const composed = wire(ops.createSubenvs(bench, subs));
  const cc = ops.parseQuvm(composed);
  assert.equal(cc.dut.combinational, true);
  assert.deepEqual(cc.agents.map((a) => a.name), ["cmd", "rsp"]);
  generate("sys_top", composed, ["tb_top.sv"], blocks);
  // the shape the gesture wrote before: the top's clock and reset kept
  const kept = `${byHand(composed, '  reset: ""\n  combinational: true\n', "  reset: rst_n\n")}reset:\n  external: true\n`;
  assert.equal(ops.parseQuvm(kept).reset.external, true);
  const old = ask(kept);
  if (old.status !== 0) {
    assert.match(old.out, /clock 'clk' is not connected to the DUT/, `the clocked top failed for another reason:\n${old.out}`);
    console.log("  ok    create subenv: a clocked bench with agents is composed as a combinational shell and generates; with its clock kept (the old shape) the generator refuses it");
  } else {
    console.log("  ok    create subenv: quick-uvm now GENERATES a composition on a clocked top (changed upstream) — createSubenvs need not make a hybrid top a shell any more");
  }

  // (2) the walls, from both sides. `add` puts the thing on a text. On the
  //     bench: `createSubenvs` must refuse to compose it. On the composition:
  //     the gesture that adds it must be refused (`hand`: no mutation writes
  //     it, or not on a shell — the text is edited instead). And the shape
  //     itself, written around the walls, is asked of the generator.
  const accepted = [];
  // `write`: the shape for the generator, when another wall of the mutations
  // (not the composition's) would refuse to write it around the composition's
  const wall = (label, add, mutRe, genRe, hand = false, write = null) => {
    assert.throws(() => ops.createSubenvs(add(bench), subs), mutRe, `${label}: the mutation should refuse to compose it`);
    if (!hand) {
      assert.throws(() => add(composed), mutRe, `${label}: added to a composition, the mutation should refuse it`);
    }
    const r = ask(hand ? add(composed) : write ? write(composed) : aroundComposition(composed, add));
    if (r.status !== 0) {
      assert.match(r.out, genRe, `${label}: refused for another reason:\n${r.out}`);
    } else {
      accepted.push(label);
    }
  };
  const legal = (label, add) => {
    const r = ask(wire(ops.createSubenvs(add(bench), subs)));
    assert.equal(r.status, 0,
      `${label}: quick-uvm refuses it now — compositionBlockers (src/quickuvm.ts) needs this wall:\n${r.out.slice(-600)}`);
  };
  const twoStream = (t) => ops.addScoreboard(t, { name: "sb1", source: "cmd", monitor: "rsp" });
  const CUSTOM = /not supported on a composition scoreboard/;

  wall("coverage", (t) => ops.addCoverage(t, "cmd"), /coverage on cmd/, /does not wire `analysis\.coverage`/);
  wall("a single-stream scoreboard", (t) => ops.addScoreboard(t, { name: "sb1", source: "cmd" }),
    /single-stream scoreboard "sb1"/, /composition scoreboard is two-stream/);
  wall("an out-of-order scoreboard",
    (t) => ops.setScoreboardField(ops.setScoreboardField(twoStream(t), "sb1", "match", "out_of_order"), "sb1", "match_key", "y"),
    /scoreboard "sb1" with match: out_of_order/, CUSTOM); // (on a composition the first of the two edits is refused)
  wall("a scoreboard with max_latency", (t) => ops.setScoreboardField(twoStream(t), "sb1", "max_latency", 4),
    /scoreboard "sb1" with max_latency/, CUSTOM);
  wall("a probe", (t) => ops.addProbe(t, { name: "pr", path: "u.x", width: 4 }),
    /the probe "pr"/, /`probes` (are not yet supported on a subsystem bench|have no place in the configuration of a subsystem)/);
  wall("a regression", (t) => ops.addRegress(t),
    /a `regress:` block/, /`regress` is not yet supported on a subsystem bench/);
  wall("a register model", (t) => ops.addRegisterModel(t, { package: "ral_pkg", block: "blk", bus_agent: "cmd" }),
    /a register model/, /must not set register_model/);
  wall("a clock list", (t) => ops.addClockDomain(t, "clk2"),
    /a `clock:` list/, /must not declare top-level `clock:`/);
  wall("a reset list",
    (t) => (t.includes("reset:\n  external: true\n")
      ? byHand(t, "reset:\n  external: true\n", "reset:\n  - { name: rst_n, active_low: true }\n")
      : `${byHand(t, '  reset: ""\n  combinational: true\n', "  reset: rst_n\n")}reset:\n  - { name: rst_n, active_low: true }\n`),
    /a `reset:` list/, /must not declare top-level `clock:`/, true);
  wall("a responder agent",
    (t) => ops.setAgentField(ops.setAgentField(t, "rsp", "mode", "responder"), "rsp", "request_valid", "v"),
    /the responder agent "rsp"/, /`mode: responder` is not supported at a subsystem top/);
  wall("a parameterized agent",
    (t) => byHand(t, "    interface: cmd_if\n", "    interface: cmd_if\n    parameters: [{ name: W, default: 8 }]\n"),
    /the parameterized agent "cmd"/, /parameters\/instances\/replicas are not supported at a subsystem top/, true);
  // (the top is packaged: `replicas` there is refused by a wall of its own —
  // QuickUVM#125, scenario 23 — so the shape is written by hand)
  // (on the bench, `replicas` next to a second agent is refused by the gesture
  // itself — `replicasRefusal`, scenario 25 — so the bench side is written by
  // hand; on the composition the gesture meets the composition's wall first)
  wall("a replicated agent", (t) => byHand(t, "    interface: cmd_if\n", "    interface: cmd_if\n    replicas: 2\n"),
    /the replicated agent "cmd"/, /replicas/, true);
  assert.throws(() => ops.setAgentField(composed, "cmd", "replicas", 2), /the replicated agent "cmd"/,
    "a replicated agent: added to a composition, the mutation should refuse it");
  wall("kind: vip", (t) => ops.setBenchField(ops.setBenchField(t, "layout", "packaged"), "kind", "vip"),
    /`kind: vip`/, /kind: vip/);
  // refused only once the shell has taken the top's reset away: on the bench
  // itself an agent may name it
  wall("an agent that names a reset",
    (t) => byHand(t, "    interface: cmd_if\n", "    interface: cmd_if\n    reset: rst_n\n"),
    /agent "cmd" with its own `reset:`/, /names reset 'rst_n', which is not a declared reset/, true);

  // what a composition's top MAY have: the mutation composes it and it generates
  legal("a two-stream scoreboard between two boundary agents", twoStream);
  legal("a scoreboard from a boundary agent to a block's agent",
    (t) => ops.addScoreboard(t, { name: "sb1", source: "cmd", monitor: "c1.cons_agent" }));
  legal("an empty analysis block", (t) => `${t}analysis: {}\n`);
  legal("a passive boundary agent", (t) => ops.setAgentActive(t, "rsp", false));
  legal("a second test", (t) => ops.addTest(t, "t_two"));

  // the way through for the bench a tutorial ends with: refused with everything
  // named, then composed once the collectors are gone and the scoreboard has a monitor
  const full = ops.addCoverage(ops.addCoverage(ops.addScoreboard(bench, { name: "sb1", source: "cmd" }), "cmd"), "rsp");
  assert.throws(() => ops.createSubenvs(full, subs),
    (e) => /coverage on cmd, rsp/.test(e.message) && /single-stream scoreboard "sb1"/.test(e.message));
  const cleared = ops.removeCoverage(ops.removeCoverage(ops.setScoreboardField(full, "sb1", "monitor", "rsp"), "cmd"), "rsp");
  generate("sys_top", wire(ops.createSubenvs(cleared, subs)), ["tb_top.sv"], blocks);

  console.log(
    accepted.length === 0
      ? "  ok    create subenv: 14 things a composition's top cannot have are refused by the mutations — to make the composition (all named at once) and to add to one — and by the generator; a two-stream scoreboard, an empty analysis, a passive agent and a second test compose and generate"
      : `  ok    create subenv: quick-uvm now GENERATES a composition whose top has: ${accepted.join("; ")} (changed upstream) — those walls of compositionBlockers may go; the mutation still refuses them`
  );

  // (3) what a composition's top takes since quick-uvm 1.4.0 (QuickUVM#144):
  //     a virtual sequence, a test's own sequence, the two automatic-sequence
  //     settings, a VIP reference. Up to 1.3.0 the generator exited 0 and left
  //     each out, and the extension walled them off; on its minimum the walls
  //     are gone, so the mutations must WRITE each thing — composing a bench
  //     that has it, and adding it to a composition — and the generator must
  //     render what they wrote. Each leg has its control: on the BENCH the
  //     thing is generated (the check can see it).
  const askDir = (text, files, pre) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-shell-"));
    pre?.(d);
    writeFileSync(join(d, "sys_top.quickuvm.yaml"), text);
    for (const [f, body] of Object.entries(files)) {
      writeFileSync(join(d, f), body);
    }
    const r = quickUvm(["generate", "-c", join(d, "sys_top.quickuvm.yaml"), "-o", join(d, "tb")], d);
    return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), tb: join(d, "tb") };
  };
  const tbFile = (tb, name) => (existsSync(join(tb, name)) ? readFileSync(join(tb, name), "utf8") : null);
  const left = (label, add, isLeftOut, pre) => {
    const plain = askDir(add(bench), {}, pre);
    assert.equal(plain.status, 0, `${label}: the ordinary bench does not generate:\n${plain.out.slice(-600)}`);
    assert.equal(isLeftOut(plain.tb), false, `${label}: the check does not see it on an ordinary bench — it proves nothing`);
    for (const [how, text] of [
      ["a bench that has it, composed", wire(ops.createSubenvs(add(bench), subs))],
      ["added to a composition", add(composed)],
    ]) {
      const g = askDir(text, blocks, pre);
      assert.equal(g.status, 0, `${label} (${how}): quick-uvm ${GEN} refuses what the mutation wrote:\n${g.out.slice(-600)}`);
      assert.equal(isLeftOut(g.tb), false,
        `${label} (${how}): quick-uvm ${GEN} generated the bench WITHOUT it — the composition leaves it out again`);
    }
  };
  left("a virtual sequence",
    (t) => ops.setTestField(
      ops.addVirtualSequence(t, { name: "both_vseq", mode: "parallel", steps: [{ agent: "cmd", sequence: "cmd_seq" }, { agent: "rsp", sequence: "rsp_seq" }] }),
      "sys_top_test", "vseq", "both_vseq"),
    (tb) => tbFile(tb, "both_vseq.svh") === null && !(tbFile(tb, "sys_top_test.svh") ?? "").includes("both_vseq"));
  left("a test's own sequence",
    (t) => ops.setTestSequence(ops.addAgentSequence(t, "cmd", { name: "cmd_burst", kind: "random", count: 4 }), "sys_top_test", { agent: "cmd", name: "cmd_burst" }),
    (tb) => !(tbFile(tb, "sys_top_test.svh") ?? "").includes("cmd_burst"));
  left("auto_virtual_sequences: false",
    (t) => ops.setBenchField(t, "auto_virtual_sequences", false),
    // off: the test starts an agent's sequence itself; left out: it starts the top sequence
    (tb) => /_vseq::type_id::create/.test(tbFile(tb, "sys_top_test.svh") ?? ""));
  left("auto_vseq_mode: sequential",
    (t) => ops.setBenchField(t, "auto_vseq_mode", "sequential"),
    (tb) => {
      const top = listFiles(tb).find((p) => /_vseq\.svh$/.test(p) && !/base_vseq/.test(p));
      return top === undefined || /\bfork\b/.test(readFileSync(top, "utf8"));
    });
  // a VIP agent: referenced on a bench (`-F` to the VIP's filelist, no local
  // copy), generated again in the bench on a composition. The VIP has NO reset:
  // one generated with a reset has `interface io_if (input clk, input rst_n)`,
  // which a composition's top — a shell without a reset — cannot connect, and
  // which the generator refuses there once it references the VIP for real
  // (QuickUVM#144; the boundary agents' missing reset is QuickUVM#145).
  {
    let vip = ops.setDut(ops.newConfigText("iovip"), { module: "iovip", clock: "clk", reset: null, resetActiveLow: true, combinational: false });
    assert.equal(ops.parseQuvm(vip).dut.reset, "");
    vip = ops.createAgent(vip, { name: "io", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "dout", width: 8 }] });
    vip = ops.setBenchField(ops.setBenchField(vip, "layout", "packaged"), "kind", "vip");
    for (const tname of ops.parseQuvm(vip).tests.map((x) => x.name)) {
      vip = ops.removeTest(vip, tname);
    }
    const vipDir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-shellvip-"));
    writeFileSync(join(vipDir, "iovip.quickuvm.yaml"), vip);
    const rv = quickUvm(["generate", "-c", join(vipDir, "iovip.quickuvm.yaml"), "-o", join(vipDir, "gen")], vipDir);
    assert.equal(rv.status, 0, `the VIP's generation failed:\n${(rv.stdout ?? "") + (rv.stderr ?? "")}`);
    const manifest = listFiles(join(vipDir, "gen")).find((f) => f.endsWith(".qvip"));
    assert.ok(manifest, "the VIP did not emit a .qvip manifest");
    // The ordinary bench of the control has no reset either: a VIP without one
    // on a bench whose top drives one does not elaborate (tb_top connects the
    // reset to a port `io_if` does not have — scenario 24). 1.4.0 generated that
    // control, exit 0, and this leg read it as "generates"; 1.5.0 refuses it.
    left("a VIP agent",
      (t) => ops.addVipAgent(ops.clearDutReset(t), "io", `vip/gen/${basename(manifest)}`),
      (tb) => tbFile(tb, "io_driver.svh") !== null,
      (d) => cpSync(vipDir, join(d, "vip"), { recursive: true }));
  }
  console.log(
    `  ok    create subenv: on quick-uvm ${GEN} a composition's top takes a virtual sequence, a test's own sequence, the two automatic-sequence settings and a VIP reference — the mutations write each (composing a bench that has it, and adding it to a composition) and the generator renders what they wrote`
  );

  // (3b) the generator renders those things — and REFUSES four shapes they can
  //      take (the review of the version limit found the gestures walking into
  //      each once the walls were down). Each: Architect refuses or reports it,
  //      and the generator refuses it too. A generator that takes one prints
  //      another line: that wall may go.
  {
    // every supported quick-uvm refuses each (an either-answer branch here
    // could not fail — review of D33): a generator that takes one fails the
    // leg, and that wall of Architect's may go
    const asked = (label, text, genRe, files = blocks, pre) => {
      const r = askDir(text, files, pre);
      assert.notEqual(r.status, 0, `${label}: quick-uvm ${GEN} now GENERATES it (changed upstream) — that wall of Architect's may go`);
      assert.match(r.out, genRe, `${label}: quick-uvm ${GEN} refused it for another reason:\n${r.out.slice(-600)}`);
    };
    // `auto_virtual_sequences: false` on a top with no agent that sends
    const pureTop = wire(ops.createSubenvs(ops.setDut(ops.newConfigText("sys_top"), {
      module: "sys_top", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false,
    }), subs));
    assert.throws(() => ops.setBenchField(pureTop, "auto_virtual_sequences", false), /nothing to start/);
    asked("tests with nothing to start", `${pureTop}auto_virtual_sequences: false\n`, /with nothing to start/);
    // a declared virtual sequence named like another generated file (a test)
    const named = { name: "sys_top_test", mode: "parallel", steps: [{ agent: "cmd", sequence: "cmd_seq" }] };
    assert.throws(() => ops.addVirtualSequence(composed, named), /named like another generated file/);
    asked("a virtual sequence named like a test", aroundComposition(composed, (t) => ops.addVirtualSequence(t, named)),
      /also the name of another generated file/);
    // the top's clock in ns over blocks clocked in ps: reported (no gesture writes it)
    const psBlock = (name, agent, active) =>
      `${blockOf(name, agent, active).replace('reset: "", combinational: true', "reset: rst_n")}reset: {external: true}\nclock: {period: 4000, unit: ps}\n`;
    const psBlocks = {
      "producer.quickuvm.yaml": psBlock("producer", "prod_agent", true),
      "consumer.quickuvm.yaml": psBlock("consumer", "cons_agent", false),
    };
    assert.deepEqual(
      ops.compositionClockUnitMismatch(ops.parseQuvm(composed), {
        p1: ops.parseQuvm(psBlocks["producer.quickuvm.yaml"]),
        c1: ops.parseQuvm(psBlocks["consumer.quickuvm.yaml"]),
      }),
      { top: "ns", blocks: "ps" }
    );
    asked("the top's clock unit against its blocks'", composed, /Give the top its clock in `ps`/, psBlocks);
    // a VIP whose interface takes a reset: since quick-uvm 1.8.0 a composition's
    // top drives it from a reset of its own (QuickUVM#145), at the level the
    // VIP's manifest says (`reset_active_low`). A manifest that does not say —
    // generated before 1.8.0 — is refused by the host (`vipResetConflict`) and
    // by the generator; one that says is taken by both.
    let rvip = ops.setDut(ops.newConfigText("iovip"), { module: "iovip", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false });
    rvip = ops.createAgent(rvip, { name: "io", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "dout", width: 8 }] });
    rvip = ops.setBenchField(ops.setBenchField(rvip, "layout", "packaged"), "kind", "vip");
    for (const tname of ops.parseQuvm(rvip).tests.map((x) => x.name)) {
      rvip = ops.removeTest(rvip, tname);
    }
    const rvipDir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-shellrvip-"));
    writeFileSync(join(rvipDir, "iovip.quickuvm.yaml"), rvip);
    const rr = quickUvm(["generate", "-c", join(rvipDir, "iovip.quickuvm.yaml"), "-o", join(rvipDir, "gen")], rvipDir);
    assert.equal(rr.status, 0, `the VIP with a reset did not generate:\n${(rr.stdout ?? "") + (rr.stderr ?? "")}`);
    const rman = listFiles(join(rvipDir, "gen")).find((f) => f.endsWith(".qvip"));
    const iface = readFileSync(join(rvipDir, "gen", "io_if.sv"), "utf8");
    const rmanText = readFileSync(rman, "utf8");
    assert.equal(ops.vipAgentReset(rmanText, "io", iface), "rst_n");
    assert.equal(ops.vipAgentResetActiveLow(rmanText, "io"), true);
    const withVip = ops.addVipAgent(composed, "io", `vip/gen/${basename(rman)}`);
    const conflict = (manText) =>
      ops.vipResetConflict(ops.parseQuvm(composed), ops.vipAgentReset(manText, "io", iface),
        ops.vipAgentConfig(manText, "io"), ops.vipAgentResetActiveLow(manText, "io"));
    assert.equal(conflict(rmanText), null, "a VIP whose manifest says its reset's level is refused on a composition");
    const took = askDir(withVip, blocks, (d) => cpSync(rvipDir, join(d, "vip"), { recursive: true }));
    assert.equal(took.status, 0, `a VIP with a reset on a composition no longer generates:\n${took.out.slice(-600)}`);
    assert.match(tbFile(took.tb, "tb_top.sv") ?? "", /^\s*io_if\s+io_if_inst\s*\(\s*\.clk\(clk\),\s*\.rst_n\(rst_n\)\s*\)/m,
      "the VIP's interface is not on the top's boundary reset");
    const oldMan = rmanText.replace(/^[ \t]*reset_active_low:[^\r\n]*\r?\n/m, "");
    assert.notEqual(oldMan, rmanText, "the manifest has no `reset_active_low` line to remove");
    assert.equal(conflict(oldMan)?.kind, "composition", "an older manifest (no reset level) is not refused by the host");
    asked("a VIP whose manifest does not say its reset's level", withVip, /does not say whether that reset is active/, blocks,
      (d) => {
        cpSync(rvipDir, join(d, "vip"), { recursive: true });
        writeFileSync(join(d, "vip", "gen", basename(rman)), oldMan);
      });
    console.log(
      `  ok    create subenv: on quick-uvm ${GEN} the walls that are left — tests with nothing to start, a virtual sequence named like another generated file, the top's clock unit, a VIP whose manifest does not say its reset's level — are each refused or reported by Architect and refused by the generator; a VIP whose manifest says it is taken by both, on the top's boundary reset`
    );
  }

  // (3c) a boundary agent's port named like the reset its interface takes
  //      (quick-uvm 1.8.0, QuickUVM#145): refused where the top generates the
  //      boundary reset (a clocked block with a top-driven reset) or where the
  //      agent takes its `block:`'s reset of that name; accepted otherwise.
  //      `boundaryResetPortClashes` must say the same, shape by shape
  {
    const blk = (name, dut) => `project: {name: ${name}}\ndut: ${dut}\nclock: {period: 10, unit: ns}\nlayout: packaged\n` +
      `agents:\n  - {name: ${name}_a, interface: ${name}_a_if, sequence_item: ${name}_a_item, ports: {inputs: [{name: d, width: 8}]}}\ntests: [{name: ${name}_t}]\n`;
    const duts = {
      clk: (n) => `{name: ${n}, clock: clk, reset: rst_n}\nreset: {external: true}`,
      arst: (n) => `{name: ${n}, clock: clk, reset: arst_n}\nreset: {external: true}`,
      norst: (n) => `{name: ${n}, clock: clk, reset: ''}`,
      comb: (n) => `{name: ${n}, combinational: true, reset: ''}`,
    };
    const topOf = (port, block) => `project: {name: top}\ndut: {name: top, clock: clk, combinational: true, reset: ''}\n` +
      `clock: {period: 10, unit: ns}\nlayout: packaged\nsubenvs:\n  - {name: p1, config: p.yaml}\n  - {name: c1, config: c.yaml}\n` +
      `agents:\n  - {name: h, interface: h_if, sequence_item: h_item${block ? `, block: ${block}` : ""}, ports: {inputs: [{name: x, width: 8}, {name: ${port}}]}}\n` +
      `tests: [{name: top_t}]\n`;
    const shapes = [
      ["clk", "rst_n", null, true],
      ["comb", "rst_n", null, false],
      ["norst", "rst_n", null, false],
      ["clk", "rst_n", "p1", true],
      ["clk", "rst_ni", null, false],
      ["arst", "arst_n", null, false],
      ["arst", "arst_n", "p1", true],
      ["arst", "rst_n", "p1", false],
    ];
    for (const [kind, port, block, refused] of shapes) {
      const label = `${kind} blocks, port ${port}${block ? `, block: ${block}` : ""}`;
      const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-brst-"));
      const files = { "p.yaml": blk("pb", duts[kind]("pb")), "c.yaml": blk("cb", duts[kind]("cb")), "top.yaml": topOf(port, block) };
      for (const [f, text] of Object.entries(files)) {
        writeFileSync(join(d, f), text);
      }
      const r = quickUvm(["generate", "-c", join(d, "top.yaml"), "-o", join(d, "tb")], d);
      const out = (r.stdout ?? "") + (r.stderr ?? "");
      if (refused) {
        assert.notEqual(r.status, 0, `${label}: quick-uvm ${GEN} takes it now — the finding may go`);
        assert.match(out, new RegExp(`has a port named '${port}'`), `${label}: refused for another reason:\n${out.slice(-600)}`);
      } else {
        assert.equal(r.status, 0, `${label}: quick-uvm ${GEN} refuses it:\n${out.slice(-600)}`);
      }
      const blocks = { p1: ops.parseQuvm(files["p.yaml"]), c1: ops.parseQuvm(files["c.yaml"]) };
      const clashes = ops.boundaryResetPortClashes(ops.parseQuvm(files["top.yaml"]), blocks);
      assert.deepEqual(clashes.map((c) => c.port), refused ? [port] : [], `${label}: Architect's finding disagrees with the generator`);
    }
    console.log(
      `  ok    create subenv: on quick-uvm ${GEN} a boundary agent's port named like the reset its interface takes (the top's boundary reset over clocked blocks with a reset, or its block's) is refused, and accepted otherwise — Architect's finding agrees in ${shapes.length} shapes`
    );
  }

  // (3d) a boundary agent on a composed block's clock and reset (`block:`, the
  //      "Runs on" row and the Signals view): each refusal of `agentBlockProblem`
  //      asked of the generator next to a block that can be chosen, and the nets the
  //      agent's interface is on in the generated top
  {
    const agentOf = (n, more = "") => `agents:\n  - {name: ${n}_a, interface: ${n}_a_if, sequence_item: ${n}_a_item, ports: {inputs: [{name: d, width: 8}${more}]}}\n`;
    // (the library's own flow style, so that a text edited and put back is the same)
    const TEN = "clock: { period: 10, unit: ns }\n";
    const blk = (n, dut, clock = TEN, agents = agentOf(n)) =>
      `project: {name: ${n}}\ndut: ${dut}\n${clock}layout: packaged\n${agents}tests: [{name: ${n}_t}]\n`;
    const top = (agents) => `project: { name: top }\ndut: { name: top, clock: clk, combinational: true, reset: '' }\n${TEN}layout: packaged\n` +
      `subenvs:\n  - { name: p1, config: p.yaml }\n  - { name: c1, config: c.yaml }\n${agents}tests: [ { name: top_t } ]\n`;
    const H = "agents:\n  - name: h\n    interface: h_if\n    sequence_item: h_item\n    ports: { inputs: [ { name: x, width: 8 } ] }\n";
    const clocked = (n) => `{name: ${n}, clock: clk, reset: rst_n}\nreset: {external: true}`;
    const C = blk("cb", clocked("cb"));
    const run = (text, p, pre) => {
      const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-block-"));
      pre?.(d);
      for (const [f, body] of Object.entries({ "top.yaml": text, "p.yaml": p, "c.yaml": C })) {
        writeFileSync(join(d, f), body);
      }
      const r = quickUvm(["generate", "-c", join(d, "top.yaml"), "-o", join(d, "tb")], d);
      return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), tb: tbFile(join(d, "tb"), "tb_top.sv") ?? "" };
    };
    const inst = (tb, iface = "h_if") => (new RegExp(`^\\s*${iface}\\s+${iface}_inst\\s*\\(([^;]*)\\);`, "m").exec(tb)?.[1] ?? "").replace(/\s+/g, "");
    const own = (tb) => [/^\s*logic\s+clk\s*;/m.test(tb), /^\s*logic\s+rst_n\s*;/m.test(tb)];

    // the blocks an agent can run on: written by the gesture, generated, connected
    const good = {
      clocked: [blk("pb", clocked("pb")), ".clk(p1_clk),.rst_n(p1_rst_n)"],
      "with a reset of another name": [blk("pb", "{name: pb, clock: clk, reset: arst_n}\nreset: {external: true}"), ".clk(p1_clk),.arst_n(p1_arst_n)"],
      "with an active-high reset": [blk("pb", "{name: pb, clock: clk, reset: rst}\nreset: {external: true, active_low: false}"), ".clk(p1_clk),.rst(p1_rst)"],
      "with no reset": [blk("pb", "{name: pb, clock: clk, reset: ''}"), /^(\.clk\()?p1_clk\)?$/],
      "with domain lists of one": [blk("pb", "{name: pb, clock: clk, reset: rst_n}\nreset: [{name: rst_n, clock: clk}]", "clock: [{name: clk, period: 10, unit: ns}]\n"), ".clk(p1_clk),.rst_n(p1_rst_n)"],
      "driving late in the period": [blk("pb", clocked("pb"), "clock: {period: 10, unit: ns, drive_offset_pct: 90}\n"), ".clk(p1_clk),.rst_n(p1_rst_n)"],
    };
    const before = run(top(H), good.clocked[0]);
    assert.equal(before.status, 0, before.out.slice(-600));
    assert.equal(inst(before.tb), ".clk(clk),.rst_n(rst_n)");
    assert.deepEqual(own(before.tb), [true, true]);
    for (const [what, [p, nets]] of Object.entries(good)) {
      const blocks = { p1: ops.parseQuvm(p), c1: ops.parseQuvm(C) };
      const text = ops.setAgentBlock(top(H), "h", "p1", blocks);
      assert.notEqual(text, top(H));
      assert.deepEqual(ops.agentBlockProblems(ops.parseQuvm(text), blocks), []);
      const r = run(text, p);
      assert.equal(r.status, 0, `a block ${what}: quick-uvm ${GEN} refuses what the gesture wrote:\n${r.out.slice(-600)}`);
      if (typeof nets === "string") {
        assert.equal(inst(r.tb), nets, `a block ${what}`);
      } else {
        assert.match(inst(r.tb), nets, `a block ${what}`);
      }
      // the only agent of the top, and no combinational block: no clock or reset of its own
      assert.deepEqual(own(r.tb), [false, false], `a block ${what}: the top still has a clock or reset of its own`);
      assert.equal(ops.setAgentBlock(text, "h", "", blocks), top(H), "the way back is not the text it was");
    }

    // the refused ones: the gesture refuses, and so does the generator, by hand
    const block = (b, more = "") => H.replace("name: h\n", `name: h\n    block: ${b}\n${more}`);
    const why = (text, p) => ops.agentBlockProblems(ops.parseQuvm(text), { p1: ops.parseQuvm(p), c1: ops.parseQuvm(C) }).map((x) => x.why);
    const refused = (label, text, p, kind, re, pre) => {
      const r = run(text, p, pre);
      assert.notEqual(r.status, 0, `${label}: quick-uvm ${GEN} takes it now — that rule may go`);
      assert.match(r.out, re, `${label}: refused for another reason:\n${r.out.slice(-600)}`);
      assert.deepEqual(why(text, p), kind, `${label}: Architect's finding disagrees`);
    };
    const clk = good.clocked[0];
    const nested = `project: {name: pb}\ndut: {name: pb, combinational: true, reset: ''}\n${TEN}layout: packaged\nsubenvs:\n  - {name: q1, config: q.yaml}\n  - {name: q2, config: r.yaml}\ntests: [{name: pb_t}]\n`;
    const inner = (d) => {
      writeFileSync(join(d, "q.yaml"), blk("qb", clocked("qb")));
      writeFileSync(join(d, "r.yaml"), blk("rb", clocked("rb")));
    };
    const bad = [
      ["combinational", "combinational", blk("pb", "{name: pb, combinational: true, reset: ''}"), /combinational block/],
      ["a composition itself", "nested", nested, /nested subsystem/, inner],
      ["whose own agent drives its reset", "own-reset", blk("pb", "{name: pb, clock: clk, reset: rst_n}", TEN, agentOf("pb", ", {name: rst_n}")), /one of its own agents/],
      // (its own agent passive: the block is refused for that one first)
      ["on whose clock the pins are a period late", "late",
        blk("pb", clocked("pb"), "clock: {period: 10, unit: ns, drive_offset_pct: 95}\n", agentOf("pb").replace("{name: pb_a", "{name: pb_a, active: false")),
        /agent 'h' drives its pins/],
    ];
    for (const [what, kind, p, re, pre] of bad) {
      assert.throws(() => ops.setAgentBlock(top(H), "h", "p1", { p1: ops.parseQuvm(p), c1: ops.parseQuvm(C) }), /cannot run on block "p1"/, what);
      refused(`a block ${what}`, top(block("p1")), p, [kind], re, pre);
      // the composition is legal without the key
      const free = run(top(H), p, pre);
      assert.equal(free.status, 0, `a block ${what}, the agent on the top's clock: refused too, so the leg proves nothing:\n${free.out.slice(-600)}`);
      // and with the agent on the other block
      assert.equal(run(ops.setAgentBlock(top(H), "h", "c1", { p1: ops.parseQuvm(p), c1: ops.parseQuvm(C) }), p, pre).status, 0, what);
    }
    refused("a block nobody composes", top(block("zz")), clk, ["unknown"], /names no composed block/);
    refused("an empty name", top(block("''")), clk, ["unknown"], /names no composed block/);
    assert.throws(() => ops.setAgentBlock(top(H), "h", "zz"), /there is no composed block "zz"/);
    for (const key of ["clock: clk", "reset: rst_n"]) {
      const text = top(block("p1", `    ${key}\n`));
      refused(`\`block:\` next to \`${key}\``, text, clk, ["domains"], /already says which clock and reset/);
      const repaired = ops.setAgentBlock(text, "h", "p1");
      assert.equal(repaired, top(block("p1")));
    }
    // (review) next to a block that cannot take the agent, taking the keys away would leave
    // the file refused: what is wrong with the block is said, without that repair
    const both = (b, p) => ops.agentBlockProblems(ops.parseQuvm(top(block(b, "    clock: clk\n"))), { p1: ops.parseQuvm(p), c1: ops.parseQuvm(C) })[0];
    assert.equal(both("p1", clk).repair, "domains");
    for (const [b, p] of [["zz", clk], ["''", clk], ["p1", bad[0][2]]]) {
      assert.equal(both(b, p).repair, undefined);
      assert.notEqual(run(top(block(b)), p).status, 0, `${b}: without \`clock:\` quick-uvm takes it, so that was the repair`);
    }
    // (review) a list with the name in it; and a value other keys take through an anchor
    refused("a list", top(block("[ p1 ]")), clk, ["unknown"], /must be text, not the list/);
    const H2 = H.replace("agents:\n", "").replace(/\bh\b/, "g").replaceAll("h_i", "g_i").replace("name: x", "name: y").replace("name: g\n", "name: g\n    block: *b\n");
    const anchored = top(block("&b p1") + H2);
    for (const [text, on] of [[anchored, ".clk(p1_clk),.rst_n(p1_rst_n)"], [ops.setAgentBlock(anchored, "h", ""), ".clk(clk),.rst_n(rst_n)"], [ops.setAgentBlock(anchored, "h", "c1"), ".clk(c1_clk),.rst_n(c1_rst_n)"]]) {
      const r = run(text, clk);
      assert.equal(r.status, 0, r.out.slice(-600));
      assert.equal(inst(r.tb), on);
      assert.equal(inst(r.tb, "g_if"), ".clk(p1_clk),.rst_n(p1_rst_n)", "the other agent stays where it was");
    }
    // (review) what the message about a block that drives its own reset says to take away:
    // the port alone is not enough next to \`external: false\` or \`reset_port:\`
    for (const [reset, more] of [["", ""], ["\nreset: {external: false}", ""], ["", "reset_port: rst_n, "]]) {
      const P = (dut, ports, key) => blk("pb", `{name: pb, clock: clk, reset: rst_n}${dut}`, TEN, agentOf("pb", ports).replace("ports:", `${key}ports:`));
      refused("a block that drives its own reset", top(block("p1")), P(reset, ", {name: rst_n}", more), ["own-reset"], /one of its own agents/);
      assert.equal(run(top(block("p1")), P(reset, "", more)).status === 0, !reset && !more, "without the port alone");
      assert.equal(run(top(block("p1")), P("", "", "")).status, 0);
    }
    // (review) a \`dut.reset\` on the composition changes neither net, nor the name a port may not have
    for (const reset of ["rst_n", "por_n"]) {
      const named = (t) => t.replace("combinational: true, reset: ''", `combinational: true, reset: ${reset}`);
      assert.equal(inst(run(named(top(block("p1"))), clk).tb), ".clk(p1_clk),.rst_n(p1_rst_n)");
      assert.equal(inst(run(named(top(H)), clk).tb), ".clk(clk),.rst_n(rst_n)");
      assert.match(run(named(top(H.replace("width: 8 }", "width: 8 }, { name: rst_n }"))), clk).out, /has a port named 'rst_n'/);
    }
    const port = top(H.replace("width: 8 }", "width: 8 }, { name: rst_n }"));
    assert.throws(() => ops.setAgentBlock(port, "h", "p1", { p1: ops.parseQuvm(clk) }), /has a port named "rst_n"/);
    // no composition at all
    const flat = ops.createAgent(ops.setDut(ops.newConfigText("top"), { module: "top", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false }),
      { name: "h", inputs: [{ name: "x", width: 8 }], outputs: [] });
    const flatBlock = flat.replace("- name: h\n", "- name: h\n    block: p1\n");
    assert.notEqual(flatBlock, flat);
    refused("`block:` on a bench that composes nothing", flatBlock, clk, ["no-composition"], /composes none/);
    assert.equal(run(ops.setAgentBlock(flatBlock, "h", ""), clk).status, 0);

    // a VIP's agent: its interface is on the block's nets, and one that takes a reset
    // is refused on a block without one — the manifest says it, which the host reads
    const vipOf = (reset, clock = "") => {
      let t = ops.setDut(ops.newConfigText("iovip"), { module: "iovip", clock: "clk", reset, resetActiveLow: true, combinational: false });
      t = ops.createAgent(t, { name: "io", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "dout", width: 8 }] });
      t = ops.setBenchField(ops.setBenchField(t, "layout", "packaged"), "kind", "vip");
      for (const tname of ops.parseQuvm(t).tests.map((x) => x.name)) {
        t = ops.removeTest(t, tname);
      }
      const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-blockvip-"));
      if (clock) {
        const given = t.replace(/^clock:.*(\n .*)*\n/m, "");
        t = `${given}clock: ${clock}\n`;
      }
      writeFileSync(join(d, "iovip.quickuvm.yaml"), t);
      assert.equal(quickUvm(["generate", "-c", join(d, "iovip.quickuvm.yaml"), "-o", join(d, "gen")], d).status, 0);
      const man = listFiles(join(d, "gen")).find((f) => f.endsWith(".qvip"));
      const text = readFileSync(man, "utf8");
      const own = { agents: [{ ...ops.vipAgentConfig(text, "io"), ref_drive_skew: ops.vipAgentDriveSkew(text, "io") }] };
      return { own, from: `vip/gen/${basename(man)}`, pre: (to) => cpSync(d, join(to, "vip"), { recursive: true }) };
    };
    const noReset = good["with no reset"][0];
    for (const [reset, p, nets] of [
      ["rst_n", clk, /^\.clk\(p1_clk\),\.rst_n\(p1_rst_n\)$/],
      [null, clk, /^(\.clk\()?p1_clk\)?$/],
      [null, noReset, /^(\.clk\()?p1_clk\)?$/],
      ["rst_n", noReset, null],
    ]) {
      const label = `a VIP ${reset ? "with" : "without"} a reset on a block ${p === clk ? "with" : "without"} one`;
      const vip = vipOf(reset);
      const blocks = { p1: ops.parseQuvm(p), c1: ops.parseQuvm(C) };
      const text = ops.setAgentBlock(ops.addVipAgent(top(H), "io", vip.from), "io", "p1", blocks);
      const io = ops.parseQuvm(text).agents.find((a) => a.name === "io");
      assert.deepEqual(io, { name: "io", from_vip: vip.from, block: "p1" });
      assert.equal(ops.vipOnResetlessBlock(io, "p1", blocks), p === noReset, label);
      const r = run(text, p, vip.pre);
      if (nets) {
        assert.equal(r.status, 0, `${label}: refused:\n${r.out.slice(-600)}`);
        assert.match(inst(r.tb, "io_if"), nets, label);
      } else {
        assert.notEqual(r.status, 0, `${label}: quick-uvm ${GEN} takes it now — the host's question may go`);
        assert.match(r.out, /has none to give it/, `${label}: refused for another reason:\n${r.out.slice(-600)}`);
      }
    }
    // (review) the VIP's pins move a fixed time after the edge: inside the block's period or not
    for (const [clock, period, late] of [
      ["{ period: 10, unit: ns }", 2, true],
      ["{ period: 10, unit: ns }", 3, false],
      ["{ period: 8, unit: ns }", 2, true], // (1.6, in whole ns)
      ["{ period: 7, unit: ns }", 2, false], // (1.4)
    ]) {
      const vip = vipOf("rst_n", clock);
      const p = blk("pb", clocked("pb"), `clock: {period: ${period}, unit: ns}\n`);
      const c = { p1: ops.parseQuvm(p), c1: ops.parseQuvm(C), "vip:io": vip.own };
      const base = ops.addVipAgent(top(H), "io", vip.from);
      const label = `a VIP generated for ${clock} on a block of ${period} ns`;
      const text = ops.setAgentBlock(base, "io", "p1"); // by hand, as it were: nothing known
      assert.deepEqual(ops.agentBlockProblems(ops.parseQuvm(text), c).map((x) => x.why), late ? ["vip-late"] : [], label);
      const r = run(text, p, vip.pre);
      assert.equal(r.status !== 0, late, `${label}:\n${r.out.slice(-600)}`);
      if (late) {
        assert.throws(() => ops.setAgentBlock(base, "io", "p1", c), /the VIP drives its pins/);
        assert.match(r.out, /drives its pins/, label);
        assert.equal(run(base, p, vip.pre).status, 0, `${label}: refused on the top's clock too`);
      } else {
        assert.equal(ops.setAgentBlock(base, "io", "p1", c), text);
      }
    }
    console.log(
      `  ok    create subenv: on quick-uvm ${GEN} an agent put on a composed block by the gesture is on that block's clock and reset nets in tb_top (${Object.keys(good).length} kinds of block, and a VIP's agent), the top's own go with the last free agent and come back with the key; a block that is combinational, a composition, without a reset to give, late or unknown, a \`clock:\` / \`reset:\` next to \`block:\` and \`block:\` on a bench without blocks are refused by both`
    );
  }

  // (4) the shell is kept: "Set as DUT" on the composed top (the review found
  //     it wrote the clock and the reset back — the shape of (1), refused), and
  //     `layout: flat` is refused by the mutation as by the generator
  const again = ops.setDut(composed, { module: "sys_top", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false });
  assert.equal(ops.parseQuvm(again).dut.combinational, true);
  generate("sys_top", again, ["tb_top.sv"], blocks);
  assert.throws(() => ops.setBenchField(composed, "layout", "flat"), /needs `layout: packaged`/);
  const flat = ask(byHand(composed, "layout: packaged\n", ""));
  assert.notEqual(flat.status, 0, "quick-uvm takes a flat composition now — setBenchField need not refuse it");
  assert.match(flat.out, /`subenvs` require `layout: packaged`/);
  // one block is no composition yet: the top keeps its clock and reset, and the
  // generator says what is missing
  const one = ops.createSubenvs(bench, [subs[0]]);
  assert.equal(ops.parseQuvm(one).dut.combinational, undefined);
  assert.match(ask(one).out, /composes >=2 child block envs/);
  console.log("  ok    create subenv: Set as DUT on a composed top keeps the shell and generates; a flat composition is refused by the mutation and by the generator; one block leaves the top as it was");

  // (5) THE BOUNDARY AGENTS' CLOCK. Up to 1.3.0, with every block CLOCKED —
  //     what the skeletons of "Create subenv" are over sequential RTL — the
  //     boundary agents' interfaces sat on a `clk` nobody declared: exit 0, the
  //     net `z`, a test that never ended (compiled and simulated on Xcelium
  //     25.09). quick-uvm 1.4.0 declares it (QuickUVM#140), and the extension's
  //     finding went with the older generators. No simulator here: the
  //     generated top is read.
  const clockedBlock = (name, agent, active) =>
    `${blockOf(name, agent, active).replace('reset: "", combinational: true', "reset: rst_n")}reset: {external: true}\n`;
  const clockedBlocks = {
    "producer.quickuvm.yaml": clockedBlock("producer", "prod_agent", true),
    "consumer.quickuvm.yaml": clockedBlock("consumer", "cons_agent", false),
  };
  const parsed = (files) => ({ p1: ops.parseQuvm(files["producer.quickuvm.yaml"]), c1: ops.parseQuvm(files["consumer.quickuvm.yaml"]) });
  assert.equal(parsed(clockedBlocks).p1.dut.combinational, undefined, "the clocked block fixture is not clocked");
  // over combinational blocks the boundary interface takes `clk` alone; over
  // clocked blocks with a reset, `clk` and the top's boundary reset (#145)
  const onBoundary = (tb) =>
    /^\s*cmd_if\s+cmd_if_inst\s*\(\s*(clk|\.clk\(clk\),\s*\.rst_n\(rst_n\))\s*\)/m.test(tbFile(tb, "tb_top.sv") ?? "");
  const declared = (tb) => /^\s*(logic|wire|bit|reg)\s+clk\s*;/m.test(tbFile(tb, "tb_top.sv") ?? "");
  // the control: with combinational blocks the net is declared, and nothing is reported
  const shared = askDir(composed, blocks);
  assert.equal(shared.status, 0);
  assert.ok(onBoundary(shared.tb) && declared(shared.tb), "combinational blocks: the top no longer puts the boundary agents on a declared `clk` — re-read the template");
  const lone = askDir(composed, clockedBlocks);
  assert.equal(lone.status, 0, `a composition over clocked blocks no longer generates:\n${lone.out.slice(-600)}`);
  assert.ok(onBoundary(lone.tb) && declared(lone.tb),
    `quick-uvm ${GEN} does not declare the boundary agents' clk over clocked blocks — the undriven clock of 1.3.0 is back (QuickUVM#140)`);
  // and since 1.8.0 a reset of the top's own, released after the blocks' (QuickUVM#145):
  // the boundary agents no longer start while the blocks are in reset
  const loneTop = tbFile(lone.tb, "tb_top.sv") ?? "";
  assert.match(loneTop, /^\s*cmd_if\s+cmd_if_inst\s*\(\s*\.clk\(clk\),\s*\.rst_n\(rst_n\)\s*\)/m,
    `quick-uvm ${GEN} does not put the boundary agents on a reset over clocked blocks (QuickUVM#145)`);
  assert.match(loneTop, /^\s*logic\s+rst_n\s*;/m, "the boundary reset is not declared");
  assert.match(loneTop, /wait \(p1_rst_n === 1'b1 && c1_rst_n === 1'b1\)/, "the boundary reset does not wait for the blocks' resets");
  assert.match(tbFile(lone.tb, "cmd_if.sv") ?? "", /interface\s+cmd_if\s*\(\s*input\s+clk\s*,\s*input\s+rst_n\s*\)/,
    "the boundary agent's interface takes no reset");
  console.log(`  ok    create subenv: on quick-uvm ${GEN} the boundary agents' interfaces are on a clk the generated top declares, over clocked blocks too — and on a reset of the top's own, released after the blocks' (QuickUVM#145)`);
}

// --- scenario 23 (Nov 2026): REPLICAS WHERE THE ENV IS PACKAGED (QuickUVM#125).
// A replicated agent gets per-replica scoreboards (`<dut>_<agent>_<i>_*`), which
// only the FLAT env threads. On a `layout: packaged` bench quick-uvm 1.3.0 exited
// 0 with an env package that included the single scoreboard's files it never
// wrote; 1.4.0 refuses the configuration. A replicated block composed under a
// parent is the same story (every composed block is an env package). Architect
// refuses the first in the mutations (`packagedReplicasGuarded`) and reports both
// (`replicas-packaged`; the composed one needs the host's `composedChild`), on
// every generator: the rule describes a bench that is broken on each of them.
{
  const tryGen = (files, top) => {
    const dir = mkdtempSync(join(tmpdir(), "quickuvm-e2e-replicas-"));
    for (const [f, t] of Object.entries(files)) {
      writeFileSync(join(dir, f), t);
    }
    const r = quickUvm(["generate", "-c", join(dir, top), "-o", join(dir, "tb")], dir);
    return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), tb: join(dir, "tb") };
  };
  const clocked = (name) =>
    ops.setDut(ops.newConfigText(name), {
      module: name, clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false,
    });
  const plain = ops.createAgent(clocked("pipe"), { name: "cmd", inputs: [{ name: "d", width: 8 }], outputs: [{ name: "q", width: 8 }] });
  const flat = ops.setAgentField(plain, "cmd", "replicas", 2);
  // the walls, both ways in
  assert.throws(() => ops.setBenchField(flat, "layout", "packaged"), /needs the flat layout/);
  assert.throws(() => ops.setAgentField(ops.setBenchField(plain, "layout", "packaged"), "cmd", "replicas", 2), /needs the flat layout/);
  // the shape, written around them (by hand), and what the extension says of it
  const packaged = `layout: packaged\n${flat}`;
  assert.deepEqual(ops.replicasWherePackaged(ops.parseQuvm(packaged)), ["cmd"]);
  const control = tryGen({ "pipe.quickuvm.yaml": flat }, "pipe.quickuvm.yaml");
  assert.equal(control.status, 0, `the flat replicated bench no longer generates:\n${control.out.slice(-600)}`);
  const pkg = tryGen({ "pipe.quickuvm.yaml": packaged }, "pipe.quickuvm.yaml");
  // a block composed under a parent, next to an ordinary one
  const blk = ops.createAgent(clocked("blk"), { name: "blk_a", inputs: [{ name: "d", width: 8 }], outputs: [{ name: "q", width: 8 }] });
  const top = ops.createSubenvs(
    ops.setDut(ops.newConfigText("sys"), { module: "sys", clock: "clk", reset: null, resetActiveLow: false, combinational: true }),
    [
      { name: "u_pipe", config: "pipe.quickuvm.yaml", params: {} },
      { name: "u_blk", config: "blk.quickuvm.yaml", params: {} },
    ]
  );
  const composedControl = tryGen({ "sys.quickuvm.yaml": top, "pipe.quickuvm.yaml": plain, "blk.quickuvm.yaml": blk }, "sys.quickuvm.yaml");
  assert.equal(composedControl.status, 0, `the composition of two plain blocks no longer generates:\n${composedControl.out.slice(-600)}`);
  const composed = tryGen({ "sys.quickuvm.yaml": top, "pipe.quickuvm.yaml": flat, "blk.quickuvm.yaml": blk }, "sys.quickuvm.yaml");
  assert.notEqual(pkg.status, 0, `quick-uvm ${GEN} generates replicas on a packaged bench — read the env package before lifting the wall`);
  assert.match(pkg.out, /`replicas` \(agent 'cmd'\) is supported on the default `layout: flat` only/);
  assert.notEqual(composed.status, 0, `quick-uvm ${GEN} composes a replicated block — read the subsystem top before lifting the finding`);
  assert.match(composed.out, /block 'pipe' uses agent `replicas`\/`instances`, which a composition does not carry/);
  console.log(`  ok    replicas: on quick-uvm ${GEN} a packaged bench and a composed block with a replicated agent are refused — the mutations refuse the first, the replicas-packaged finding reports both`);
}

// --- scenario 24 (Dec 2026): A VIP AND ITS CONSUMER AGREE ON THE RESET, BOTH WAYS.
// quick-uvm 1.4.0 refused a VIP whose interface takes a reset on a bench that has
// none to connect — and checked nothing the other way round: a VIP generated
// WITHOUT a reset, on a bench whose top drives one, exited 0 with a tb_top that
// instantiated `io_if io_if_inst (.clk(clk), .rst_n(rst_n));` on the VIP's
// `interface io_if (input clk);` (a port that does not exist — the bench did
// not elaborate). quick-uvm refuses both ways (since 1.5.0, QuickUVM#147) and by
// name (QuickUVM#147), reads the reset of a VIP generated before 1.4.0 from its
// interface, and judges a selftest by what its top writes. Architect refuses the
// same in "Add VIP agent" (`vipResetConflict`), before the agent is written; every
// OTHER way into such a shape ("Set as DUT" on a consumer, the reset gestures, a
// hand edit) is left to the generator — asked here for "Set as DUT" and for one
// hand edit (a reset list next to `dut.reset: ''`).
{
  const vipOf = (withReset) => {
    let v = ops.setDut(ops.newConfigText("iovip"), { module: "iovip", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false });
    v = ops.createAgent(v, { name: "io", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "dout", width: 8 }] });
    v = ops.setBenchField(ops.setBenchField(v, "layout", "packaged"), "kind", "vip");
    for (const t of ops.parseQuvm(v).tests.map((x) => x.name)) {
      v = ops.removeTest(v, t);
    }
    if (!withReset) {
      v = ops.clearDutReset(v);
    }
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-vipreset-"));
    writeFileSync(join(d, "iovip.quickuvm.yaml"), v);
    const r = quickUvm(["generate", "-c", join(d, "iovip.quickuvm.yaml"), "-o", join(d, "gen")], d);
    assert.equal(r.status, 0, `the VIP did not generate:\n${(r.stdout ?? "") + (r.stderr ?? "")}`);
    const man = readFileSync(join(d, "gen", "iovip.qvip"), "utf8");
    const iface = readFileSync(join(d, "gen", "io_if.sv"), "utf8");
    return { d, man, iface, reset: ops.vipAgentReset(man, "io", iface) };
  };
  const withReset = vipOf(true);
  const without = vipOf(false);
  assert.equal(withReset.reset, "rst_n");
  assert.match(without.iface, /interface io_if \(input clk\);/);
  assert.equal(without.reset, null, "a VIP without a reset: its manifest names no port, its interface takes none");

  const consumer = () =>
    ops.setDut(ops.newConfigText("pipe"), { module: "pipe", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false });
  const drives = {
    "reset: {external: true}": (t) => t,
    "an unset external": (t) => {
      const unset = t.replace(/reset:\n  external: true\n/, "");
      assert.notEqual(unset, t, "setDut no longer writes `reset: {external: true}` in this form — the leg would repeat the one above");
      return unset;
    },
    "a reset list": (t) => ops.resetAsList(t),
  };
  const none = { "dut.reset ''": (t) => ops.clearDutReset(t) };
  const genWith = (vip, text) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-vipcons-"));
    cpSync(vip.d, join(d, "vip"), { recursive: true });
    writeFileSync(join(d, "pipe.quickuvm.yaml"), text);
    const r = quickUvm(["generate", "-c", join(d, "pipe.quickuvm.yaml"), "-o", join(d, "tb")], d);
    const out = (r.stdout ?? "") + (r.stderr ?? "");
    const top = r.status === 0 ? readFileSync(join(d, "tb", "tb_top.sv"), "utf8") : "";
    return { status: r.status, out, top };
  };
  const consume = (shape) => ops.addVipAgent(shape(consumer()), "io", "vip/gen/iovip.qvip");

  // the agreeing pairs generate, and the interface gets what it takes
  for (const [what, shape] of Object.entries(drives)) {
    const text = consume(shape);
    assert.equal(ops.vipResetConflict(ops.parseQuvm(text), "rst_n")?.kind ?? null, null, what);
    const g = genWith(withReset, text);
    assert.equal(g.status, 0, `${what} + a VIP with a reset no longer generates:\n${g.out.slice(-500)}`);
    assert.match(g.top, /io_if io_if_inst \(\.clk\(clk\), \.rst_n\(rst_n\)\);/, what);
  }
  for (const [what, shape] of Object.entries(none)) {
    const text = consume(shape);
    assert.equal(ops.vipResetConflict(ops.parseQuvm(text), null)?.kind ?? null, null, what);
    const g = genWith(without, text);
    assert.equal(g.status, 0, `${what} + a VIP without a reset no longer generates:\n${g.out.slice(-500)}`);
    assert.match(g.top, /io_if io_if_inst \((?:clk|\.clk\(clk\))\);/, what);
    // the direction 1.4.0 already checked: refused by Architect and by the generator
    assert.equal(ops.vipResetConflict(ops.parseQuvm(text), "rst_n")?.kind ?? null, "needs-reset", what);
    const r = genWith(withReset, text);
    assert.notEqual(r.status, 0, `${what} + a VIP with a reset is no longer refused by quick-uvm ${GEN}`);
    assert.match(r.out, /takes a reset \('rst_n'\), but this bench has no top-driven reset/);
  }

  // the reverse: Architect refuses it on every top-driven reset, and so does the
  // generator (1.4.0 wrote the port the interface does not have, exit 0)
  for (const [what, shape] of Object.entries(drives)) {
    const text = consume(shape);
    assert.equal(ops.vipResetConflict(ops.parseQuvm(text), null)?.kind ?? null, "takes-none", what);
    const g = genWith(without, text);
    assert.notEqual(g.status, 0, `${what} + a VIP without a reset: quick-uvm ${GEN} generates it — the reverse is no longer refused (QuickUVM#147)`);
    assert.match(g.out, /whose interface takes no\s+reset/, `${what}: quick-uvm ${GEN} refused it for another reason:\n${g.out.slice(-500)}`);
  }
  // by name: the VIP's `rst_n` on a bench whose reset is `arst_n`
  const renamed = ops.addVipAgent(
    ops.setDut(ops.newConfigText("pipe"), { module: "pipe", clock: "clk", reset: "arst_n", resetActiveLow: true, combinational: false }),
    "io", "vip/gen/iovip.qvip"
  );
  assert.equal(ops.vipResetConflict(ops.parseQuvm(renamed), "rst_n")?.kind, "name-differs");
  const byName = genWith(withReset, renamed);
  assert.notEqual(byName.status, 0, `a VIP reset of another name: quick-uvm ${GEN} generates it — no longer refused (QuickUVM#147)`);
  assert.match(byName.out, /takes the\s+reset 'rst_n', but this bench connects 'arst_n'/, `quick-uvm ${GEN} refused the renamed reset for another reason:\n${byName.out.slice(-500)}`);

  // a gesture that is NOT guarded: "Set as DUT" on a consumer that agreed with its
  // reset-less VIP gives the bench a top-driven reset. The mutation writes it (the
  // manifest is another file, which only "Add VIP agent" reads); the generator
  // refuses the bench it would have written without a word on 1.4.0.
  const agreed = consume(none["dut.reset ''"]);
  const setAgain = ops.setDut(agreed, { module: "pipe", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false });
  assert.equal(ops.vipResetConflict(ops.parseQuvm(setAgain), null)?.kind ?? null, "takes-none", "Set as DUT wrote a reset next to a reset-less VIP");
  const late = genWith(without, setAgain);
  assert.notEqual(late.status, 0, `"Set as DUT" on a consumer of a reset-less VIP: quick-uvm ${GEN} generates it`);
  assert.match(late.out, /whose interface takes no\s+reset/, late.out.slice(-500));

  // a VIP generated BEFORE 1.4.0: its manifest names no reset, its interface takes
  // one. The reset is read from the interface, by Architect and by the generator.
  const old = { ...withReset, d: mkdtempSync(join(tmpdir(), "quickuvm-e2e-vipold-")) };
  cpSync(withReset.d, old.d, { recursive: true });
  const oldMan = withReset.man.split("\n").filter((l) => !/^\s+reset:/.test(l)).join("\n");
  assert.notEqual(oldMan, withReset.man, "the manifest of a VIP with a reset names it — nothing was taken out");
  writeFileSync(join(old.d, "gen", "iovip.qvip"), oldMan);
  assert.equal(ops.vipAgentReset(oldMan, "io", null), undefined, "an older manifest says nothing");
  assert.equal(ops.vipAgentReset(oldMan, "io", withReset.iface), "rst_n", "...its interface does");
  const noReset = consume(none["dut.reset ''"]);
  const oldVip = genWith(old, noReset);
  assert.notEqual(oldVip.status, 0, `a pre-1.4.0 VIP with a reset on a bench without one: quick-uvm ${GEN} generates it — its interface is not read`);
  assert.match(oldVip.out, /takes a reset \('rst_n'\), but this bench has no top-driven reset/, oldVip.out.slice(-500));
  assert.equal(genWith(old, consume(drives["reset: {external: true}"])).status, 0, "a pre-1.4.0 VIP with a reset on a bench that drives it no longer generates");

  // a selftest under a reset LIST: its top has no multi-domain path and puts every
  // interface on the clock alone — a VIP with a reset is refused there, a VIP
  // without one agrees (`benchInterfaceReset`, as `selftest_top.sv.j2`)
  const selftest = (t) => ops.setBenchField(ops.setBenchField(ops.resetAsList(t), "layout", "packaged"), "kind", "selftest");
  const st = consume(selftest);
  assert.equal(ops.parseQuvm(st).kind, "selftest");
  assert.ok(Array.isArray(ops.parseQuvm(st).reset), "the selftest keeps its reset list");
  assert.equal(ops.vipResetConflict(ops.parseQuvm(st), "rst_n")?.kind ?? null, "needs-reset");
  assert.equal(ops.vipResetConflict(ops.parseQuvm(st), null)?.kind ?? null, null);
  const stWith = genWith(withReset, st);
  assert.notEqual(stWith.status, 0, `a selftest under a reset list + a VIP with a reset: quick-uvm ${GEN} generates it`);
  assert.match(stWith.out, /takes a reset \('rst_n'\), but this bench has no top-driven reset/, stWith.out.slice(-500));
  const stWithout = genWith(without, st);
  assert.equal(stWithout.status, 0, `a selftest under a reset list + a VIP without a reset no longer generates:\n${stWithout.out.slice(-500)}`);

  // a hand edit (review of D30): a reset LIST next to `dut.reset: ''`. The list
  // reaches the interfaces whatever the DUT's own reset says — a VIP with a reset
  // agrees there, a VIP without one is refused. `vipResetConflict` judged this by
  // the DUT's reset and had both the wrong way round.
  const listed = consume(drives["a reset list"]);
  const listedNoDutReset = listed.replace(/^(\s+)reset: rst_n$/m, "$1reset: ''");
  assert.notEqual(listedNoDutReset, listed, "the consumer's dut.reset is no longer written as `reset: rst_n`");
  assert.ok(Array.isArray(ops.parseQuvm(listedNoDutReset).reset) && ops.parseQuvm(listedNoDutReset).dut.reset === "");
  assert.equal(ops.vipResetConflict(ops.parseQuvm(listedNoDutReset), "rst_n")?.kind ?? null, null);
  assert.equal(ops.vipResetConflict(ops.parseQuvm(listedNoDutReset), null)?.kind ?? null, "takes-none");
  const lw = genWith(withReset, listedNoDutReset);
  assert.equal(lw.status, 0, `a reset list next to dut.reset '' + a VIP with a reset no longer generates:\n${lw.out.slice(-500)}`);
  assert.match(lw.top, /io_if io_if_inst \(\.clk\(clk\), \.rst_n\(rst_n\)\);/);
  const lwo = genWith(without, listedNoDutReset);
  assert.notEqual(lwo.status, 0, `a reset list next to dut.reset '' + a VIP without a reset: quick-uvm ${GEN} generates it`);
  assert.match(lwo.out, /whose interface takes no\s+reset/, lwo.out.slice(-500));

  console.log(
    `  ok    VIP reset: on quick-uvm ${GEN} a VIP and its consumer agree both ways and by name — refused by the generator and by Architect's "Add VIP agent"; "Set as DUT" on a consumer is refused by the generator; a pre-1.4.0 VIP is read from its interface; a selftest under a reset list takes only a VIP without a reset; a reset list reaches the interfaces whatever dut.reset says`
  );
}

// --- scenario 25 (Dec 2026): WHAT THE VALIDATION CHECKLIST FOUND (docs/validation-2026-12.md).
// Three shapes the extension wrote or let through without a word, each refused
// by quick-uvm at load: `replicas` next to a second agent (and the other rules of
// `validate_replicas`), an agent's `reset_port` next to `reset: {external: true}`,
// a test named like a library sequence with another letter case. Each rule is
// asked of the generator, with a CONTROL the generator accepts.
{
  const askGen = (text) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-checklist-"));
    writeFileSync(join(d, "pipe.quickuvm.yaml"), text);
    const r = quickUvm(["generate", "-c", join(d, "pipe.quickuvm.yaml"), "-o", join(d, "tb")], d);
    return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
  };
  let solo = ops.setDut(ops.newConfigText("pipe"), { module: "pipe", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false });
  solo = ops.createAgent(solo, { name: "a", inputs: [{ name: "d_a", width: 8 }], outputs: [{ name: "q_a", width: 8 }] });
  const two = ops.createAgent(solo, { name: "b", inputs: [{ name: "d_b", width: 8 }], outputs: [{ name: "q_b", width: 8 }] });

  // (1) replicas: the control generates; next to a second agent it is refused
  //     by the gesture, reported by the finding, refused by the generator
  const replicated = ops.setAgentField(solo, "a", "replicas", 2);
  const control = askGen(replicated);
  assert.equal(control.status, 0, `a sole replicated agent no longer generates:\n${control.out.slice(-500)}`);
  assert.throws(() => ops.setAgentField(two, "a", "replicas", 2), /must be the bench's only agent/);
  const doc2 = two.replace("    interface: a_if\n", "    interface: a_if\n    replicas: 2\n");
  assert.notEqual(doc2, two);
  assert.deepEqual(ops.replicasRefusal(ops.parseQuvm(doc2)), { agent: "a", index: 0, why: "not-sole" });
  const notSole = askGen(doc2);
  assert.notEqual(notSole.status, 0, `quick-uvm ${GEN} generates replicas next to a second agent — replicasRefusal's "not-sole" may go`);
  assert.match(notSole.out, /must be the SOLE agent/);
  //     the other rules of validate_replicas, each with the reason it names
  const otherRules = [
    ["coverage", ops.addCoverage(solo, "a").replace("    interface: a_if\n", "    interface: a_if\n    replicas: 2\n"), /does not yet wire coverage/],
    ["no-reset", ops.clearDutReset(replicated), /needs `reset: \{external: true\}`/],
  ];
  for (const [why, text, re] of otherRules) {
    assert.equal(ops.replicasRefusal(ops.parseQuvm(text))?.why, why, why);
    const g = askGen(text);
    assert.notEqual(g.status, 0, `quick-uvm ${GEN} generates replicas with "${why}" — replicasRefusal may go`);
    assert.match(g.out, re, why);
  }

  // (2) reset_port next to external: true — refused; the control, the same bench
  //     without the agent's reset_port, generates (the message's first way out)
  const withPort = ops.createAgent(
    ops.setDut(ops.newConfigText("pipe"), { module: "pipe", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false }),
    { name: "a", inputs: [{ name: "d_a", width: 8 }, { name: "arst_n", width: 1 }], outputs: [] }
  ).replace("    interface: a_if\n", "    interface: a_if\n    reset_port: arst_n\n");
  assert.deepEqual(ops.resetPortRefusals(ops.parseQuvm(withPort)).map((r) => r.why), ["external"]);
  const portExternal = askGen(withPort);
  assert.notEqual(portExternal.status, 0, `quick-uvm ${GEN} takes reset_port next to external: true — resetPortRefusals may go`);
  assert.match(portExternal.out, /reset_port is an AGENT-DRIVEN reset/);
  const withoutPort = askGen(withPort.replace("    reset_port: arst_n\n", ""));
  assert.equal(withoutPort.status, 0, `the bench without reset_port no longer generates:\n${withoutPort.out.slice(-500)}`);

  // (3) a test named like a library sequence, letter case apart
  const withSeq = ops.addAgentSequence(solo, "a", { name: "one_bean", kind: "random" });
  assert.throws(() => ops.addTest(withSeq, "One_Bean"), /is a sequence of agent "a"/);
  const byHand = withSeq.replace(/tests:\n/, "tests:\n  - { name: One_Bean }\n");
  assert.notEqual(byHand, withSeq);
  const caseOnly = askGen(byHand);
  assert.notEqual(caseOnly.status, 0, `quick-uvm ${GEN} takes a test named like a sequence by letter case — the name walls may compare exactly again`);
  assert.match(caseOnly.out, /Two generated files are named/);
  console.log(
    `  ok    checklist (Dec 2026): on quick-uvm ${GEN} replicas next to a second agent, without a top-driven reset or with coverage, reset_port next to external: true, and a test named like a sequence by letter case are refused by the generator, and Architect says so first`
  );
}

// --- scenario 26 (Dec 2026): WHAT AN INDEPENDENT REVIEW OF THE SCHEMA FOUND
// (docs/quickuvm-schema-reference.md, corrected). Each rule the extension now
// keeps is asked of the generator, with its control.
{
  const askGen = (text) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-review-"));
    writeFileSync(join(d, "pipe.quickuvm.yaml"), text);
    const r = quickUvm(["generate", "-c", join(d, "pipe.quickuvm.yaml"), "-o", join(d, "tb")], d);
    const files = {};
    if (r.status === 0) {
      for (const f of readdirSync(join(d, "tb"), { recursive: true })) {
        const fp = join(d, "tb", String(f));
        if (statSync(fp).isFile()) {
          files[String(f)] = readFileSync(fp, "utf8");
        }
      }
    }
    return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), files };
  };
  const differ = (x, y) =>
    [...new Set([...Object.keys(x.files), ...Object.keys(y.files)])].filter((k) => x.files[k] !== y.files[k]);
  let base = ops.setDut(ops.newConfigText("pipe"), { module: "pipe", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false });
  base = ops.createAgent(base, { name: "a", inputs: [{ name: "d_a", width: 8 }], outputs: [{ name: "q_a", width: 8 }] });
  base = ops.createAgent(base, { name: "b", inputs: [{ name: "d_b", width: 8 }], outputs: [{ name: "q_b", width: 8 }] });

  // (1) max_latency on a scoreboard without a monitor: dropped up to 1.8.0,
  //     refused since 1.9.0 (D34) — on a bench's only one, and next to a second
  const one = ops.addScoreboard(base, { name: "s", source: "a" });
  assert.throws(() => ops.setScoreboardField(one, "s", "max_latency", 5), /two-stream/);
  const two = ops.addScoreboard(one, { name: "u", source: "b" });
  const late = (text) => {
    const t = text.replace(/name: s, source: a\b/, "name: s, source: a, max_latency: 5");
    assert.notEqual(t, text);
    assert.deepEqual(ops.latencyWithoutMonitor(ops.parseQuvm(t)), [0]);
    return askGen(t);
  };
  for (const [what, text] of [["the only scoreboard", one], ["one of two", two]]) {
    const g = askGen(text);
    assert.equal(g.status, 0, g.out.slice(-500));
    const l = late(text);
    assert.notEqual(l.status, 0, `quick-uvm ${GEN} takes max_latency without a monitor (${what})`);
    assert.match(l.out, /max_latency/);
  }
  //     control: on two streams the bound reaches the comparator
  const streams = ops.setScoreboardField(one, "s", "monitor", "b");
  const bound = ops.setScoreboardField(streams, "s", "max_latency", 5);
  assert.deepEqual(ops.latencyWithoutMonitor(ops.parseQuvm(bound)), []);
  const g2 = askGen(streams);
  const g2l = askGen(bound);
  assert.equal(g2l.status, 0, g2l.out.slice(-500));
  assert.notDeepEqual(differ(g2, g2l), [], "the control: a two-stream comparator no longer takes max_latency");

  // (2) a single clock mapping's `name` is the clock's NET since 1.9.0 (1.8.0
  //     refused one other than `clk`): it is connected to the port `dut.clock`;
  //     collapsing a one-domain list keeps the port and generates
  const named = base.replace(/^clock:\n/m, "clock:\n  name: core\n").replace(/^(  clock: )clk$/m, "$1sysclk");
  assert.match(named, /^clock:\n  name: core\n/m);
  const gn = askGen(named);
  assert.equal(gn.status, 0, gn.out.slice(-500));
  assert.match(gn.files["tb_top.sv"] ?? "", /\.sysclk\(core\)/);
  let list = ops.addClockDomain(base, "sysclk");
  list = ops.removeClockDomain(list, "clk");
  assert.equal(askGen(list).status, 0, "a one-domain list");
  const collapsed = ops.collapseClocks(list);
  assert.equal(ops.parseQuvm(collapsed).dut.clock, "sysclk");
  const gc = askGen(collapsed);
  assert.equal(gc.status, 0, `the collapsed single clock does not generate:\n${gc.out.slice(-500)}`);
  assert.match(gc.files["tb_top.sv"] ?? "", /\.sysclk\(clk\)/);

  // (3) drive_offset_pct is 0..99: 0 generates, 100 is refused
  const off = (n) => ops.setClockDomainField(base, "clk", "drive_offset_pct", n);
  assert.equal(askGen(off(0)).status, 0, "drive_offset_pct 0 no longer generates");
  assert.throws(() => off(100), /full period/, "the edit does not write what is a full period (1.13.0)");
  assert.match(askGen(off(0).replace(/drive_offset_pct: 0/, "drive_offset_pct: 100")).out, /must be in 0\.\.99/);
  console.log(
    `  ok    schema review (Dec 2026): on quick-uvm ${GEN} max_latency is refused without a monitor and applied with one; a clock mapping's name is the net connected to dut.clock, and the collapsed list generates; drive_offset_pct takes 0 and refuses 100`
  );
}

// --- scenario 27 (Dec 2026, D34): WHAT quick-uvm 1.9.0 REFUSES, and the walls
// that say it with the edit. Each shape is asked of the generator by hand (the
// mutation refuses to write it), next to a control that generates.
{
  const rules = async (name) => {
    const outfile = join(outDir, `${name}-190.mjs`);
    await esbuild.build({ entryPoints: [`src/${name}.ts`], outfile, bundle: true, format: "esm", platform: "node", logLevel: "silent",
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
    return import(pathToFileURL(outfile));
  };
  const { isSvName } = await rules("heuristics");
  const { passiveResetAgent } = await rules("configcheck");
  const askGen = (text) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-190-"));
    writeFileSync(join(d, "pipe.quickuvm.yaml"), text);
    const r = quickUvm(["generate", "-c", join(d, "pipe.quickuvm.yaml"), "-o", join(d, "tb")], d);
    const top = join(d, "tb", "tb_top.sv");
    return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), top: existsSync(top) ? readFileSync(top, "utf8") : "" };
  };
  let base = ops.setDut(ops.newConfigText("pipe"), { module: "pipe", clock: "clk_i", reset: "rst_n", resetActiveLow: true, combinational: false });
  base = ops.createAgent(base, { name: "a", inputs: [{ name: "d_a", width: 8 }], outputs: [{ name: "q_a", width: 8 }], inouts: [{ name: "sd", width: 4 }] });
  const pair = ops.createAgent(base, { name: "b", inputs: [{ name: "d_b", width: 8 }], outputs: [{ name: "q_b", width: 8 }] });
  const edit = (text, change) => {
    const doc = parseYaml(text);
    change(doc);
    return stringifyYaml(doc);
  };
  const generates = (what, text) => {
    const r = askGen(text);
    assert.equal(r.status, 0, `${what} (the control) should generate:\n${r.out.slice(-600)}`);
  };
  const refusedFor = (what, text, re) => {
    const r = askGen(text);
    assert.notEqual(r.status, 0, `quick-uvm ${GEN} takes ${what} — Architect's wall may go`);
    assert.match(r.out, re, `${what}: refused for another reason:\n${r.out.slice(-600)}`);
  };
  generates("the bench", pair);

  // (1) dut.clock under a list: one of the domains; the gestures keep it so
  const list = ops.addClockDomain(pair, "sck");
  generates("two clock domains", list);
  refusedFor("a dut.clock outside the clock list", edit(list, (d) => { d.dut.clock = "other"; }), /dut\.clock/);
  generates("the DUT's clock domain renamed", ops.setClockDomainField(list, "clk_i", "name", "clk_a"));
  generates("the DUT's clock domain removed", ops.removeClockDomain(list, "clk_i"));
  generates("an agent's domain renamed", ops.setClockDomainField(ops.setAgentField(list, "b", "clock", "sck"), "sck", "name", "sck2"));

  // (2) port names the generated interface already has
  for (const name of ["clk", "cb1"]) {
    refusedFor(`a port named ${name}`, edit(base, (d) => { d.agents[0].ports.inputs[0].name = name; }), new RegExp(name));
    assert.throws(() => ops.createAgent(base, { name: "x", inputs: [{ name, width: 1 }], outputs: [] }), /cannot have a port named/);
  }
  // each shape below is also the `port-refused` finding of a hand-written file
  const flagged = (text) => ops.portRefusals(ops.parseQuvm(text)).map((p) => p.key);
  // (3) an inout's line is no random field; pullup / open drain on an input
  const port = (dir, keys) => edit(base, (d) => Object.assign(d.agents[0].ports[dir][0], keys));
  assert.deepEqual(flagged(port("inouts", { enum: { P: 0, Q: 1 } })), ["enum"]);
  assert.deepEqual(flagged(port("inouts", { constraint: "sd == 0" })), ["constraint"]);
  assert.deepEqual(flagged(port("inputs", { pullup: true })), ["pullup"]);
  assert.deepEqual(flagged(port("inputs", { open_drain: true })), ["open_drain"]);
  assert.deepEqual(flagged(port("outputs", { pullup: true })), []);
  refusedFor("an inout with an enum", port("inouts", { enum: { P: 0, Q: 1 } }), /enum/);
  refusedFor("a constraint on an inout's line", port("inouts", { constraint: "sd == 0" }), /sd/);
  refusedFor("a pullup on an input", port("inputs", { pullup: true }), /pullup/);
  refusedFor("open drain on an input", port("inputs", { open_drain: true }), /open_drain/);
  assert.throws(() => ops.setAgentPortField(base, "a", "sd", "enum", { P: 0, Q: 1 }), /no symbolic type/);
  assert.throws(() => ops.setAgentPortField(base, "a", "sd", "constraint", "sd == 0"), /never random/);
  assert.throws(() => ops.setAgentPortField(base, "a", "d_a", "pullup", true), /no effect on an input/);
  assert.throws(() => ops.setAgentPortField(base, "a", "d_a", "open_drain", true), /only an inout/);
  generates("a constraint on what the bench drives", ops.setAgentPortField(base, "a", "sd", "constraint", "sd_o != 0"));
  generates("a pullup on an output", ops.setAgentPortField(base, "a", "q_a", "pullup", true));

  // (4) replicas next to a virtual sequence
  const solo = edit(base, (d) => { delete d.agents[0].ports.inouts; });
  const rep = ops.setAgentField(solo, "a", "replicas", "2");
  generates("replicas", rep);
  const step = { name: "v", mode: "sequential", steps: [{ agent: "a", sequence: "a_seq" }] };
  generates("a virtual sequence", ops.addVirtualSequence(solo, step));
  refusedFor("replicas next to a virtual sequence", edit(ops.addVirtualSequence(solo, step), (d) => { d.agents[0].replicas = 2; }), /virtual sequence/);
  assert.throws(() => ops.addVirtualSequence(rep, step), /virtual sequence/);

  // (5) a VIP has no top and no virtual sequences of its own
  const vip = edit(ops.setBenchField(ops.setBenchField(solo, "layout", "packaged"), "kind", "vip"), (d) => { delete d.tests; });
  generates("a VIP", vip);
  for (const [key, value] of [["top_name", "my_top"], ["auto_virtual_sequences", false]]) {
    refusedFor(`${key} on a VIP`, edit(vip, (d) => { d[key] = value; }), new RegExp(key));
    assert.throws(() => ops.setBenchField(vip, key, value), /not on a VIP/);
  }
  refusedFor("unverified_ports on a VIP", edit(vip, (d) => { d.dut.unverified_ports = ["x"]; }), /unverified_ports/);

  // (6) a reset only passive agents declare; the polarity of a reset that is not there
  const passive = edit(solo, (d) => {
    delete d.reset;
    d.agents[0].active = false;
    d.agents[0].ports.inputs.push({ name: "rst_n" });
  });
  refusedFor("a reset that only a passive agent declares", passive, /rst_n/);
  assert.deepEqual(passiveResetAgent(ops.parseQuvm(passive)), { agent: "a", port: "rst_n" });
  generates("every agent passive, the reset from the top", ops.setAgentActive(solo, "a", false));
  const noReset = ops.setDut(solo, { module: "pipe", clock: "clk_i", reset: null, resetActiveLow: true, combinational: false });
  generates("no reset", noReset);
  refusedFor("a polarity without a reset", edit(noReset, (d) => { d.reset = { active_low: false }; }), /active_low/);
  assert.throws(() => ops.setResetDomainField(noReset, "rst_n", "active_low", false), /no polarity/);

  // --- from the review of the walls: each was written without a word
  // (8) a constraint on a field that is not random, from either side
  refusedFor("a constraint with randomize: false on an inout", port("inouts", { constraint: "sd_oe == 0", randomize: false }), /randomize=false/);
  assert.deepEqual(flagged(port("inouts", { constraint: "sd_oe == 0", randomize: false })), ["not-random"]);
  refusedFor("a constraint on an output", port("outputs", { constraint: "q_a != 0" }), /outputs are sampled/);
  assert.deepEqual(flagged(port("outputs", { constraint: "q_a != 0" })), ["not-random"]);
  // open drain taken off an output keeps its pullup, as quick-uvm advises
  const drained = port("outputs", { open_drain: true, pullup: true });
  refusedFor("open drain on an output", drained, /open_drain/);
  generates("the same output, open drain taken off", ops.setAgentPortField(drained, "a", "q_a", "open_drain", false));

  // (9) the DUT port of a NAMED single clock survives a reset list, and back
  const clockPorts = (what, text) => {
    const r = askGen(text);
    assert.equal(r.status, 0, `${what}:\n${r.out.slice(-600)}`);
    const inst = r.top.slice(r.top.search(/\bpipe\b[^;]*\bdut_inst\b/));
    return [...inst.slice(0, inst.indexOf(");")).matchAll(/\.(\w+)\s*\(\s*(\w+)\s*\)/g)].filter((m) => !/rst|por/.test(m[1])).map((m) => m[1]);
  };
  const named = edit(solo, (d) => { delete d.dut.clock; d.clock = { name: "core" }; });
  assert.deepEqual(clockPorts("a named clock", named), ["clk"]);
  assert.deepEqual(clockPorts("... with a second reset", ops.addResetDomain(named, "por_n")), ["clk"]);
  assert.deepEqual(clockPorts("... with the reset as a list", ops.resetAsList(named)), ["clk"]);
  const byName = edit(ops.resetAsList(solo), (d) => { delete d.dut.clock; d.clock = { name: "sysclk" }; });
  assert.deepEqual(clockPorts("a clock whose name is the port (a reset list)", byName), ["sysclk"]);
  assert.deepEqual(clockPorts("... and back to a single reset", ops.collapseResets(byName)), ["sysclk"]);

  // (10) the DUT's clock domain removed next to one the DUT drives
  const observed = edit(solo, (d) => {
    d.clock = [{ name: "clk_i" }, { name: "sck", source: "dut" }, { name: "clk_b" }];
    d.agents[0].clock = "clk_b";
  });
  generates("an observed clock", observed);
  generates("dut.clock's domain removed", ops.removeClockDomain(observed, "clk_i"));

  // (11) the YAML 1.1 forms of `combinational`
  const comb = edit(ops.resetAsList(solo), (d) => { d.dut.combinational = true; }).replace("combinational: true", "combinational: yes");
  generates("combinational: yes, back to a single reset", ops.collapseResets(comb));
  const clocked = edit(solo, (d) => { d.clock = { name: "core" }; d.dut.combinational = false; }).replace("combinational: false", "combinational: no");
  generates("combinational: no, a second clock", ops.addClockDomain(clocked, "clk_b"));

  // (12) the bench's sections on a VIP; a nested sequence's count; a quoted 100
  refusedFor("a test on a VIP", edit(vip, (d) => { d.tests = [{ name: "smoke" }]; }), /tests/);
  refusedFor("a probe on a VIP", edit(vip, (d) => { d.probes = [{ name: "p", path: "u.x" }]; }), /probes/);
  assert.throws(() => ops.addTest(vip, "smoke"), /not on a VIP/);
  assert.throws(() => ops.addProbe(vip, { name: "p", path: "u.x", width: 1 }), /not on a VIP/);
  const nested = ops.addAgentSequence(ops.addAgentSequence(solo, "a", { name: "s1", kind: "random" }), "a", { name: "nst", kind: "nested", steps: ["s1"] });
  const counted = edit(nested, (d) => { d.agents[0].sequences[1].count = 5; });
  refusedFor("a count on a nested sequence", counted, /no item count/);
  generates("the count taken away", ops.setAgentSequenceField(counted, "a", "nst", "count", ""));
  generates("num_items: \"100\" on a test that runs a library sequence",
    edit(nested, (d) => { d.tests = [{ name: "t1", num_items: "100", sequence: { agent: "a", name: "s1" } }]; }));

  // (7) reserved words, in names an identifier check lets through
  for (const word of ["small", "checker"]) {
    refusedFor(`a test named ${word}`, ops.addTest(base, word), /reserved word/);
    assert.equal(isSvName(word), false);
  }
  console.log(
    `  ok    1.9.0 (D34): dut.clock outside a clock list, ports clk / cb1, a type or a line constraint on an inout, pullup / open drain on an input, replicas with a virtual sequence, a bench key on a VIP, a reset only a passive agent declares, a polarity without a reset and reserved words are refused by quick-uvm ${GEN}, and Architect says so first`
  );
}

// --- scenario 28 (Dec 2026): `quick-uvm status` SAYS WHAT A GENERATION WOULD CHANGE.
// The M badges are its answer (`changedFiles`, src/genstate.ts), read from a text meant
// for a person: a release that words a note differently must fail here, not go quiet.
{
  const outfile = join(outDir, "genstate-28.mjs");
  await esbuild.build({ entryPoints: ["src/genstate.ts"], outfile, bundle: true, format: "esm", platform: "node", logLevel: "silent" });
  const { changedEntries, changedFiles } = await import(pathToFileURL(outfile));
  // `describe` (quick-uvm 1.14.0) says the same as data: compared at every step. An older
  // one does not have it, and the extension asks the three commands there
  const whole = quickUvm(["describe", "--help"], outDir).status === 0;
  console.log(`      (\`describe\`: ${whole ? "compared with the three commands at every step" : "this quick-uvm does not have it, nothing to compare"})`);
  const ws = mkdtempSync(join(tmpdir(), "quickuvm-e2e-status-"));
  const cfg = join(ws, "b.quickuvm.yaml");
  const file = (n) => join(ws, "tb", n);
  const generateNow = () => {
    const r = quickUvm(["generate", "-c", cfg, "-o", join(ws, "tb")], ws);
    assert.equal(r.status, 0, (r.stdout + r.stderr).slice(-600));
  };
  const changed = () => {
    const r = quickUvm(["status", "-c", cfg, "-o", join(ws, "tb")], ws);
    assert.equal(r.status, 0, (r.stdout + r.stderr).slice(-600));
    const names = [...changedFiles(r.stdout)].sort();
    if (whole) {
      const d = quickUvm(["describe", "-c", cfg, "-o", join(ws, "tb")], ws);
      assert.equal(d.status, 0, (d.stdout + d.stderr).slice(-600));
      const answer = JSON.parse(d.stdout);
      assert.deepEqual([...changedEntries(answer.status.files)].sort(), names, "`describe` and `status`");
      for (const [part, args] of [["manifest", ["-o", join(ws, "tb")]], ["resolved", []]]) {
        const one = quickUvm([part === "resolved" ? "resolve" : part, "-c", cfg, ...args], ws);
        assert.deepEqual(answer[part], JSON.parse(one.stdout), part);
      }
    }
    return names;
  };
  let base = ops.setDut(ops.newConfigText("cbox"), { module: "cbox", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false });
  base = ops.createAgent(base, { name: "a", inputs: [{ name: "ax", width: 4 }], outputs: [{ name: "ay", width: 4 }] });
  base = ops.addAgentSequence(base, "a", { name: "run", kind: "directed" });
  const seqs = (n) => ops.setAgentSequenceField(base, "a", "run", "count", String(n));
  writeFileSync(cfg, seqs(4));
  generateNow();
  assert.deepEqual(changed(), [], "a fresh bench");
  // the user's code in a marked section is no difference
  const body = readFileSync(file("run.svh"), "utf8").replace(/(pragma quickuvm custom body begin[^\n]*\n)/, "$1    // mine\n");
  assert.match(body, /\/\/ mine/);
  writeFileSync(file("run.svh"), body);
  assert.deepEqual(changed(), [], "a hand-written section");
  // the configuration moves on: that file, and only it; a generation settles it
  writeFileSync(cfg, seqs(5));
  assert.deepEqual(changed(), ["run.svh"]);
  generateNow();
  assert.match(readFileSync(file("run.svh"), "utf8"), /\/\/ mine/);
  assert.deepEqual(changed(), [], "after the generation, the hand-written section kept");
  // an untouched section that would be refreshed (tb_top's DUT instance), then one
  // the user edited while the generated one changes
  const second = ops.createAgent(seqs(5), { name: "b", inputs: [{ name: "bx", width: 4 }], outputs: [{ name: "by", width: 4 }] });
  writeFileSync(cfg, second);
  assert.ok(changed().includes("tb_top.sv"), changed().join(", "));
  const top = readFileSync(file("tb_top.sv"), "utf8").replace(/(pragma quickuvm custom dut_connections begin[^\n]*\n)/, "$1    // mine\n");
  assert.match(top, /\/\/ mine/);
  writeFileSync(file("tb_top.sv"), top);
  assert.ok(changed().includes("tb_top.sv"), "an edited section whose generated text has moved on");
  generateNow();
  assert.deepEqual(changed(), [], "a kept section is not reported for ever");
  console.log(`  ok    status: quick-uvm ${GEN} names the files a generation would change, not the user's marked sections, and nothing after the generation`);
}

// --- scenario 29 (Dec 2026, D37): WHAT A TEST STARTS. The tree and the diagram say it
// (`testStart`, src/teststart.ts); here each shape is generated and read back.
{
  const outfile = join(outDir, "teststart-29.mjs");
  await esbuild.build({ entryPoints: ["src/teststart.ts"], outfile, bundle: true, format: "esm", platform: "node", logLevel: "silent" });
  const { testsOf, testStart, sequencerOf, vipKey } = await import(pathToFileURL(outfile));
  const genFile = join(outDir, "genstate-29.mjs");
  await esbuild.build({ entryPoints: ["src/genstate.ts"], outfile: genFile, bundle: true, format: "esm", platform: "node", logLevel: "silent" });
  const { configurationFile, sectionStart } = await import(pathToFileURL(genFile));
  /** [class, where] of every sequence a class starts, in order */
  const started = (sv) => {
    const made = new Map([...sv.matchAll(/(\w+)\s*=\s*(\w+)(?:\s*#\([^;]*?\))?::type_id::create/g)].map((m) => [m[1], m[2]]));
    return [...sv.matchAll(/(\w+)\.start\(\s*([\w.[\]]+)/g)].map((m) => [made.get(m[1]), m[2]]);
  };
  let compared = 0;
  let opened = 0;
  const vips = {};
  const check = (what, text, blocks = {}) => {
    const ws = mkdtempSync(join(tmpdir(), "quickuvm-e2e-start-"));
    writeFileSync(join(ws, "b.quickuvm.yaml"), text);
    const parsed = {};
    for (const [name, t] of Object.entries(blocks)) {
      writeFileSync(join(ws, `${name}.quickuvm.yaml`), t);
      parsed[name] = ops.parseQuvm(t);
    }
    const r = quickUvm(["generate", "-c", join(ws, "b.quickuvm.yaml"), "-o", join(ws, "tb")], ws);
    assert.equal(r.status, 0, `${what}:\n${(r.stdout + r.stderr).slice(-900)}`);
    const files = listFiles(join(ws, "tb"));
    const read = (n) => stripComments(readFileSync(files.find((f) => basename(f) === n) ?? "", "utf8"));
    const cfg = ops.parseQuvm(text);
    const children = Object.fromEntries((cfg.subenvs ?? []).map((s) => [s.name, parsed[s.config.replace(".quickuvm.yaml", "")]]));
    Object.assign(children, vips);
    // "Open the configuration": the file and the user's section of it are there, for
    // the Env, every agent the bench generates and every test
    const m = quickUvm(["manifest", "-c", join(ws, "b.quickuvm.yaml"), "-o", join(ws, "tb")], ws);
    assert.equal(m.status, 0, m.stderr.slice(-600));
    const manifest = JSON.parse(m.stdout);
    for (const a of cfg.agents ?? []) {
      assert.equal(configurationFile(manifest, `agent:${a.name}`) === null, Boolean(a.from_vip), `${what}: agent ${a.name}`);
    }
    for (const id of ["env", ...(cfg.agents ?? []).filter((a) => !a.from_vip).map((a) => `agent:${a.name}`), ...testsOf(cfg).map((t) => `test:${t.name}`)]) {
      const at = configurationFile(manifest, id);
      const text = at && readFileSync(join(ws, "tb", at.file), "utf8");
      assert.ok(text && sectionStart(text, at.section)?.empty, `${what}: the configuration of ${id} (${at?.file})`);
      if (id === "env") {
        assert.match(text, new RegExp(`class ${cfg.dut?.name ?? cfg.project?.name}_env_cfg\\b`), what);
      }
      opened += 1;
    }
    for (const t of testsOf(cfg)) {
      const s = testStart(cfg, t.test, children);
      const sv = read(`${t.name}.svh`);
      const got = started(sv);
      const label = `${what}, ${t.name}`;
      compared += 1;
      if (s.waits) {
        assert.deepEqual(got, [], label);
        assert.match(sv, new RegExp(`repeat \\(${s.waits.periods}\\)`), label);
        continue;
      }
      if (s.on.kind === "instances") {
        assert.ok(got.length > 1 && got.every(([c]) => c === s.sequence), `${label}: ${got}`);
        continue;
      }
      assert.deepEqual(got, [[s.sequence, `e.${sequencerOf(s).replace(/\.sqr$/, "_agnt.sqr")}`]], label);
      if (s.on.kind !== "vsqr") {
        continue;
      }
      const vs = read(`${s.sequence}.svh`);
      assert.deepEqual(
        started(vs).map(([c, at]) => [c, at.replace(/^p_sequencer\./, "").replace(/_v?sqr$/, "")]),
        // a block's sequencer is `<subenv>_<agent>`, a nested composition's `<subenv>`
        s.steps.map((x) => {
          const agent = (children[x.target]?.agents ?? []).find((a) => x.block && x.sequence.endsWith(`${a.name}_seq`))?.name;
          return [x.sequence, agent ? `${x.target}_${x.sequence.replace(/_seq$/, "")}` : x.target];
        }),
        `${label}: ${s.sequence}`
      );
      assert.equal(/\bfork\b/.test(vs), s.parallel, `${label}: ${s.sequence} in parallel`);
    }
  };
  const agent = (t, n) => ops.createAgent(t, { name: n, inputs: [{ name: `${n}_x`, width: 4 }], outputs: [{ name: `${n}_y`, width: 1 }] });
  const edit = (t, fn) => {
    const d = parseYaml(t);
    fn(d);
    return stringifyYaml(d);
  };
  const top = ops.setDut(ops.newConfigText("boxes"), { module: "boxes", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false });
  const one = agent(top, "a");
  const two = agent(one, "b");
  check("one agent", ops.addTest(one, "more"));
  check("the default test", edit(one, (d) => { delete d.tests; }));
  check("two agents", two);
  check("two agents, one after another", edit(two, (d) => { d.auto_vseq_mode = "sequential"; }));
  check("no automatic virtual sequence", edit(two, (d) => { d.auto_virtual_sequences = false; }));
  check("the first agent passive", ops.setAgentActive(two, "a", false));
  check("every agent passive", edit(ops.setAgentActive(one, "a", false), (d) => { d.tests = [{ name: "t", num_items: 33 }]; }));
  check("a responder next to an agent that sends", edit(two, (d) => { Object.assign(d.agents[0], { mode: "responder", request_valid: "a_y" }); }));
  check("a responder only", edit(one, (d) => { Object.assign(d.agents[0], { mode: "responder", request_valid: "a_y" }); }));
  const lib = ops.addAgentSequence(ops.addAgentSequence(two, "b", { name: "few", kind: "random" }), "b", { name: "box", kind: "nested", steps: ["few", "few"] });
  check("library and virtual sequences", edit(lib, (d) => {
    d.virtual_sequences = [
      { name: "v1", body: [{ agent: "b", sequence: "few" }, { agent: "a", sequence: "a_seq" }] },
      { name: "v2", mode: "parallel", body: [{ agent: "a", sequence: "a_seq" }, { agent: "b", sequence: "b_seq" }] },
    ];
    d.tests = [
      { name: "t0" },
      { name: "t1", vseq: "v1" },
      { name: "t2", vseq: "v2" },
      { name: "t3", sequence: { agent: "b", name: "box" } },
      { name: "t4", sequence: { agent: "b", name: "few", count: 3 } },
    ];
  }));
  check("the automatic virtual sequence by name", edit(two, (d) => { d.tests = [{ name: "t", vseq: "boxes_vseq" }]; }));
  check("a replicated agent", edit(one, (d) => { d.agents[0].replicas = 3; }));
  // a composition: two blocks (one with a responder), a boundary agent
  const block = (n, more = (t) => t) =>
    more(agent(ops.setDut(ops.newConfigText(n), { module: n, clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false }), `${n}_a`));
  const blocks = {
    p: block("p", (t) => edit(agent(t, "p_r"), (d) => { Object.assign(d.agents[1], { mode: "responder", request_valid: "p_r_y" }); })),
    q: block("q"),
  };
  const comp = ops.createSubenvs(top, [
    { name: "u_p", config: "p.quickuvm.yaml", params: {} },
    { name: "u_q", config: "q.quickuvm.yaml", params: {} },
  ]);
  check("a composition", comp, blocks);
  const bounded = agent(comp, "c");
  check("a composition with a boundary agent", bounded, blocks);
  check("... one after another", edit(bounded, (d) => { d.auto_vseq_mode = "sequential"; }), blocks);
  check("one block composed twice", ops.createSubenvs(top, [
    { name: "u_1", config: "q.quickuvm.yaml", params: {} },
    { name: "u_2", config: "q.quickuvm.yaml", params: {} },
  ]), blocks);
  check("blocks with a namespace", edit(comp, (d) => { d.subenvs[0].namespace = "lo"; d.subenvs[1].namespace = true; }), blocks);
  check("a composition without tests:", edit(comp, (d) => { delete d.tests; }), blocks);
  check("... without the automatic virtual sequence", edit(bounded, (d) => { d.auto_virtual_sequences = false; }), blocks);
  // a VIP's agent sends, watches or answers as its manifest says
  for (const [role, more] of [["sends", {}], ["watches", { active: false }], ["answers", { mode: "responder", request_valid: "v_y" }]]) {
    const src = edit(agent(ops.newConfigText("vipsrc"), "v"), (d) => {
      Object.assign(d.agents[0], more);
      Object.assign(d, { kind: "vip", layout: "packaged" });
      for (const k of ["tests", "dut", "analysis", "clock", "reset"]) delete d[k];
    });
    const ws = mkdtempSync(join(tmpdir(), "quickuvm-e2e-startvip-"));
    writeFileSync(join(ws, "v.quickuvm.yaml"), src);
    const r = quickUvm(["generate", "-c", join(ws, "v.quickuvm.yaml"), "-o", join(ws, "vip")], ws);
    assert.equal(r.status, 0, (r.stdout + r.stderr).slice(-900));
    const manifest = listFiles(ws).find((f) => f.endsWith(".qvip"));
    const own = ops.vipAgentConfig(readFileSync(manifest, "utf8"), "v");
    const noReset = ops.setDut(ops.newConfigText("boxes"), { module: "boxes", clock: "clk", reset: null, resetActiveLow: true, combinational: false });
    const from = (t) => edit(t, (d) => { d.layout = "packaged"; d.agents = [{ name: "v", from_vip: manifest.replaceAll("\\", "/") }, ...(d.agents ?? [])]; });
    vips[vipKey("v")] = { agents: [own] };
    check(`a VIP agent that ${role}`, from(noReset));
    check(`a VIP agent that ${role}, next to another`, from(agent(noReset, "b")));
  }
  console.log(`  ok    what a test starts: ${compared} generated tests of 23 benches start what the tree and the diagram say (quick-uvm ${GEN}); ${opened} configurations of an agent, the Env or a test are where "Open the configuration" looks`);
}

// --- scenario 30 (Dec 2026): THE NAMES A GENERATED CLASS HAS ALREADY, AND WHAT THE
// GESTURES WRITE WHERE THE RELEASES DIFFER. The extension's lists are the generator's
// own (quick-uvm 1.13.0), and its rule (`nameProblems`) says of a set of
// configurations, the legal neighbours included, exactly what the generator refuses.
// A port with a `type:` has its width written by the gesture: generated by every
// supported release.
{
  const py = (code, input) => {
    const r = spawnSync("python", ["-c", code], { env: { ...process.env, PYTHONUTF8: "1" }, encoding: "utf8", input, maxBuffer: 1 << 26 });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const theirs = py(`
import json, quick_uvm.models as m
names = ("_UVM_SEQ_VARIABLES", "_UVM_SEQ_METHODS", "_UVM_COMPONENT_MEMBERS", "_UVM_ITEM_CALLS")
v = [getattr(m, n, None) for n in names]
print(json.dumps(None if None in v else [sorted(x.split() if isinstance(x, str) else x) for x in v]))`);
  if (theirs) {
    const ours = [ops.UVM_SEQUENCE_VARIABLES, ops.UVM_SEQUENCE_METHODS, ops.UVM_COMPONENT_MEMBERS, ops.UVM_ITEM_CALLS];
    assert.deepEqual(ours.map((l) => [...l].sort()), theirs);
  }
  let asked = 0;
  if (ops.generatorAtLeast(1, 13)) {
    const outfile = join(outDir, "membernames.mjs");
    await esbuild.build({ entryPoints: ["src/membernames.ts"], outfile, bundle: true, format: "esm", platform: "node", logLevel: "silent" });
    const { nameProblems } = await import(pathToFileURL(outfile));
    const agent = (name, inputs, output) => ({
      name, interface: `${name}_if`, sequence_item: `${name}_seq_item`,
      ports: { inputs, outputs: [{ name: output, width: 8, randomize: false }] },
    });
    const bench = () => ({
      project: { name: "d" }, dut: { name: "d", clock: "clk", reset: "" }, clock: { period: 10, unit: "ns" },
      agents: [agent("a", [{ name: "x", width: 2 }], "y"), agent("b", [{ name: "p" }], "q")],
      tests: [{ name: "t0" }], analysis: { scoreboards: [{ name: "sb0", source: "a" }], coverage: ["a"] },
    });
    const seq = (c, name) => { (c.agents[0].sequences ??= []).push({ name }); };
    const RM = { package: "p", block: "regs", bus_agent: "a", coverage: true };
    // what is named, and the names it is given: some taken, some only near it
    const places = {
      sequence: [seq, "body req reseed sequencer_t do_item type_id status p_sequencer factory plain"],
      "a sequence a test starts": [(c, n) => { seq(c, n); c.tests.push({ name: "t1", sequence: { agent: "a", name: n } }); }, "status check factory plain a_seq1"],
      "a sequence a virtual sequence starts": [(c, n) => { seq(c, n); c.virtual_sequences = [{ name: "v", body: [{ agent: "a", sequence: n }] }]; }, "a_seq1 a_seq2 p_sequencer factory status"],
      "a sequence a nested one starts": [(c, n) => { seq(c, n); c.agents[0].sequences.push({ name: "nn", kind: "nested", steps: [n] }); }, "step_0 step_1 status"],
      "a virtual sequence": [(c, n) => { c.virtual_sequences = [{ name: n, body: [{ agent: "a", sequence: "a_seq" }] }]; }, "body p_sequencer status plain"],
      "a virtual sequence a test starts": [(c, n) => { c.virtual_sequences = [{ name: n, body: [{ agent: "a", sequence: "a_seq" }] }]; c.tests[0].vseq = n; }, "status e plain"],
      test: [(c, n) => { c.tests[0].name = n; }, "run e env_cfg factory seq body plain"],
      scoreboard: [(c, n) => { c.analysis.scoreboards[0].name = n; }, "env_cfg vsqr phase a_agnt b_agent a_cov b_cov d_scoreboard end_of_elaboration_phase e run plain"],
      "a scoreboard beside an unnamed one": [(c, n) => { c.analysis.scoreboards = [{ source: "a" }, { name: n, source: "a" }]; }, "d_sbd_scoreboard d_scoreboard plain"],
      "one of two scoreboards": [(c, n) => { c.analysis.scoreboards[0].name = n; c.analysis.scoreboards.push({ name: "sb1", source: "a" }); }, "d_scoreboard d_sb1_scoreboard plain"],
      agent: [(c, n) => { c.agents[1] = agent(n, [{ name: "p" }], "q"); }, "env envs"],
      "an input": [(c, n) => { c.agents[0].ports.inputs.push({ name: n }); }, "create compare copy do_copy print type_name tr randomize"],
      "an output of the other agent": [(c, n) => { c.agents[1].ports.outputs.push({ name: n, randomize: false }); }, "create compare copy get_type clone"],
      "an input above a type": [(c, n) => { c.agents[0].ports.inputs = [{ name: n }, { name: "x", width: 2, enum: { R0: 0 } }]; }, "x_e x_t"],
      "an input below a type": [(c, n) => { c.agents[0].ports.inputs = [{ name: "x", width: 2, enum: { R0: 0 } }, { name: n }]; }, "x_e x_t"],
      "a port next to an incrementing sequence": [(c, n) => { c.agents[0].ports.inputs.push({ name: n }); c.agents[0].sequences = [{ name: "inc", kind: "incrementing", field: "x" }]; }, "tr t"],
      "the register block": [(c, n) => { c.register_model = { ...RM, block: n }; }, "check e bus_adapter start plain"],
      "the register adapter": [(c, n) => { c.register_model = { ...RM, adapter: n }; }, "check reg2bus vsqr a_agnt reg_cov_h sbd cov probe_mon e plain"],
      "the register adapter beside an unnamed scoreboard": [(c, n) => { c.analysis.scoreboards = [{ source: "a" }]; c.register_model = { ...RM, adapter: n }; }, "sbd plain"],
      "the register adapter beside a covered probe": [(c, n) => { c.probes = [{ name: "k", path: "u.k", coverage: true }]; c.register_model = { ...RM, adapter: n }; }, "probe_mon plain"],
      "the register frontdoor": [(c, n) => { c.register_model = { ...RM, frontdoor: n }; }, "check start reg2bus plain"],
      probe: [(c, n) => { c.probes = [{ name: n, path: "u.k" }]; }, "mon_cb plain"],
      "a real probe": [(c, n) => { c.probes = [{ name: n, path: "u.k", real: true }]; }, "mon_cb plain"],
      "a real probe beside another": [(c, n) => { c.probes = [{ name: n, path: "u.k", real: true }, { name: "z", path: "u.z" }]; }, "mon_cb plain"],
      "a port next to the reset": [(c, n) => { c.dut.reset = "rst_n"; c.agents[0].ports.inputs.push({ name: "rst_n" }, { name: n }); }, "tr t"],
      "a port next to the reset of a combinational DUT": [(c, n) => { c.dut = { name: "d", combinational: true }; c.agents[0].ports.inputs.push({ name: "rst_n" }, { name: n }); }, "tr t"],
      "a port next to a reset, without a DUT": [(c, n) => { delete c.dut; c.kind = "selftest"; c.layout = "packaged"; c.agents[0].ports.inputs.push({ name: "rst_n" }, { name: n }); }, "tr t"],
      "a port of a VIP next to a reset": [(c, n) => { c = Object.assign(c, { kind: "vip", layout: "packaged" }); for (const k of ["dut", "tests", "analysis"]) delete c[k]; c.agents[0].ports.inputs.push({ name: "rst_n" }, { name: n }); }, "tr compare create t"],
    };
    const shapes = {
      flat: (c) => c,
      packaged: (c) => ({ ...c, layout: "packaged" }),
      "no analysis": ({ analysis: _, ...c }) => c,
      "no coverage": (c) => (c.analysis ? { ...c, analysis: { scoreboards: c.analysis.scoreboards } } : c),
      "field macros": (c) => ({ ...c, agents: c.agents.map((a) => ({ ...a, seq_item_style: "field_macros" })) }),
    };
    const ws = mkdtempSync(join(tmpdir(), "quickuvm-e2e-names-"));
    const cases = [];
    for (const [shape, make] of Object.entries(shapes)) {
      for (const [place, [write, names]] of Object.entries(places)) {
        for (const name of names.split(" ")) {
          const c = bench();
          write(c, name);
          const config = make(c);
          const file = join(ws, `n${cases.length}.quickuvm.yaml`);
          writeFileSync(file, JSON.stringify(config));
          cases.push({ what: `${shape}: ${place} "${name}"`, config, file });
        }
      }
    }
    // a composition: the names of its blocks are the environment's too
    for (const n of ["b1", "b2"]) {
      const c = { ...bench(), dut: { name: n, combinational: true, reset: "" }, agents: [agent(`${n}_a`, [{ name: "x" }], "y")] };
      delete c.analysis;
      writeFileSync(join(ws, `${n}.yaml`), JSON.stringify(c));
    }
    const top = () => ({
      project: { name: "d" }, layout: "packaged", dut: { name: "d", combinational: true, reset: "" },
      subenvs: ["1", "2"].map((n) => ({ name: `u${n}`, config: `b${n}.yaml` })), agents: [agent("a", [{ name: "x" }], "y")],
      tests: [{ name: "t0" }], analysis: { scoreboards: [{ name: "s0", source: "u1.b1_a", monitor: "u2.b2_a" }] },
    });
    for (const [place, [write, names]] of Object.entries({
      "a boundary agent": [(c, n) => { c.agents = [agent(n, [{ name: "x" }], "y")]; }, "u1 env v1"],
      "a cross-block scoreboard": [(c, n) => { c.analysis.scoreboards[0].name = n; }, "u2 vsqr env_cfg phase build_phase type_id type_name get_type get_object_type a_agnt d_scoreboard v1"],
      "a block": [(c, n) => { c.subenvs[0].name = n; c.analysis.scoreboards[0].source = `${n}.b1_a`; }, "vsqr env_cfg phase build_phase connect_phase type_id type_name get_type get_object_type a_agnt a_agent a_cfg d_env_cfg d_virtual_sequencer d_s0_scoreboard a s0 e v1"],
      "a test of a composition": [(c, n) => { c.tests[0].name = n; }, "factory run e plain"],
    })) {
      for (const name of names.split(" ")) {
        const config = top();
        write(config, name);
        const file = join(ws, `c${cases.length}.quickuvm.yaml`);
        writeFileSync(file, JSON.stringify(config));
        cases.push({ what: `composition: ${place} "${name}"`, config, file });
      }
    }
    const refused = py(`
import contextlib, io, json, sys
from quick_uvm import cli
out = []
for f in json.load(sys.stdin):
    said = io.StringIO()
    try:
        with contextlib.redirect_stderr(said), contextlib.redirect_stdout(said):
            cli._load_config(f)
        out.append("")
    except SystemExit:
        out.append(said.getvalue() or "refused")
    except Exception as e:
        out.append(e.format_message() if hasattr(e, "format_message") else repr(e))
print(json.dumps(out))`, JSON.stringify(cases.map((c) => c.file)));
    const differ = [];
    cases.forEach((c, i) => {
      const ours = nameProblems(c.config).map((p) => `${p.owner}/${p.why}`);
      if (ours.length > 0 !== (refused[i] !== "")) {
        differ.push(`${c.what}: here [${ours}], quick-uvm: ${refused[i].slice(0, 300)}`);
      }
    });
    assert.deepEqual(differ, []);
    asked = cases.length;
    assert.ok(refused.some((x) => x) && refused.some((x) => !x));
    // the two other rules of 1.13.0 (`lateDrives`, `deadCoverage`), each with a neighbour
    const other = (edit) => {
      const c = bench();
      edit(c);
      const file = join(ws, "other.quickuvm.yaml");
      writeFileSync(file, JSON.stringify(c));
      return quickUvm(["generate", "-c", file, "-o", join(ws, "tb")], ws);
    };
    const slow = (pct) => (c) => { c.clock = { period: 2, unit: "ns", drive_offset_pct: pct }; };
    const late = other(slow(75));
    assert.notEqual(late.status, 0);
    assert.match(late.stdout + late.stderr, /a full period/);
    assert.equal(other(slow(74)).status, 0);
    const probe = (coverage) => (c) => { c.kind = "selftest"; c.layout = "packaged"; c.probes = [{ name: "k", path: "u.k", coverage }]; };
    const dead = other(probe(true));
    assert.notEqual(dead.status, 0);
    assert.match(dead.stdout + dead.stderr, /no DUT to look into/);
    assert.equal(other(probe(false)).status, 0);
  }
  let t = ops.setDut(ops.newConfigText("typed"), { module: "typed", clock: "clk", reset: null, resetActiveLow: true, combinational: false });
  t = ops.createAgent(t, { name: "a", inputs: [{ name: "x", width: 1 }, { name: "n", width: 1 }], outputs: [{ name: "y", width: 1 }] });
  t = ops.setAgentPortField(t, "a", "x", "type", "logic [7:0]");
  t = ops.setAgentPortField(t, "a", "n", "type", "int");
  t = ops.setCoverageBin(ops.upgradeCoverage(ops.addCoverage(t, "a"), "a", "x"), "a", "x", "low", { range: [0, 7] });
  t = ops.setClockDomainField(ops.setClockDomainField(t, "clk", "period", 1000), "clk", "unit", "ps");
  const ws = mkdtempSync(join(tmpdir(), "quickuvm-e2e-typed-"));
  writeFileSync(join(ws, "t.quickuvm.yaml"), t);
  const g = quickUvm(["generate", "-c", join(ws, "t.quickuvm.yaml"), "-o", join(ws, "tb")], ws);
  assert.equal(g.status, 0, (g.stdout + g.stderr).slice(-900));
  const iface = readFileSync(listFiles(ws).find((f) => f.endsWith("a_if.sv")), "utf8");
  assert.match(iface, /\[7:0\]\s*x\b/, "the port is as wide as its type");
  assert.doesNotMatch(iface, /\[[^\]]*\]\s*n\b/, "`width: 1` next to `int` is one wire");
  console.log(`  ok    the names a generated class has already: ${theirs ? "the generator's own lists" : "not listed by this quick-uvm"}, ${asked} configurations judged as it judges them; a typed port's width is the one the gesture writes`);
}

// --- scenario 31 (Jan 2027): THE DECLARED CONFIGURATION FIELDS (`knobs:`, 1.14.0).
// (1) The extension's rule (`knobProblems`, src/knobs.ts) says of a table of shapes what
// quick-uvm says of them, each refusal beside a legal neighbour. (2) The benches the
// gestures write generate, and the fields, the values and the classes of `knobView` are
// those of `resolve`'s `configuration`: of an ordinary bench, of a composition over a
// block used twice, of a bench that takes an agent from a VIP. Asked of the generator
// whether it has the key, and not of its version: a quick-uvm being developed has the
// key before it has the number. The line that the generated class prints for a field is the
// one the results read from a log.
{
  const ws = mkdtempSync(join(tmpdir(), "quickuvm-e2e-knobs-"));
  const put = (name, text) => (writeFileSync(join(ws, name), text), join(ws, name));
  const HEAD = "project: { name: duo }\ndut: { name: duo, combinational: true }\n";
  const AG = (name, knobs = "", port = "") =>
    `  - { name: ${name}, interface: ${name}_if, sequence_item: ${name}_item, ${knobs && `knobs: ${knobs}, `}ports: { inputs: [ { name: ${name}_i, width: 8${port} } ] } }\n`;
  const first = quickUvm(["resolve", "-c", put("first.quickuvm.yaml", `${HEAD}agents:\n${AG("jb", "[ { name: idle, width: 8, default: 0 } ]")}`)], ws);
  const has = first.status === 0;
  if (!has) {
    assert.match(first.stdout + first.stderr, /unknown key `knobs`|knobs[\s\S]*Extra inputs are not permitted/, "the key is refused for what it is");
  }
  assert.ok(has || !ops.generatorAtLeast(1, 14), "quick-uvm 1.14 has the key");
  if (!has) {
    console.log(`  skip  the declared configuration fields: quick-uvm ${GEN} has no \`knobs:\` (new in 1.14.0) and refuses the key, as the finding says`);
  } else {
    const outfile = join(outDir, "knobs.mjs");
    await esbuild.build({
      stdin: {
        contents: 'export * from "./src/knobs"; export * from "./src/yamlread"; export { nameProblems } from "./src/membernames"; export { vipKey } from "./src/teststart"; export { parseSimLog } from "./src/results"; export { parseDocument } from "yaml";',
        resolveDir: process.cwd(), loader: "ts",
      },
      outfile, bundle: true, format: "esm", platform: "node", logLevel: "silent",
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    });
    const k = await import(pathToFileURL(outfile));
    const read = (text) => k.asRead(k.foldMerges(k.parseDocument(text))); // (as the gestures judge a file with merge keys)
    ops.setGeneratorVersion("1.14.0"); // (the mutations ask; restored below)
    const py = (code, input) => {
      const r = spawnSync("python", ["-c", code], { cwd: ws, env: { ...process.env, PYTHONUTF8: "1" }, encoding: "utf8", input, maxBuffer: 1 << 26 });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };
    const lists = py("import json, quick_uvm.models as m; print(json.dumps([sorted(m._UVM_OBJECT_MEMBERS), sorted(m._UVM_ENUM_VALUES)]))");
    assert.deepEqual([[...k.UVM_OBJECT_MEMBERS].sort(), [...k.UVM_ENUM_VALUES].sort()], lists);

    // (1) ---- the table: a place, and what stands there
    const blk = put("blk.yaml", `project: { name: blk }\ndut: { name: blk, combinational: true }\nagents:\n${AG("rx", "[ { name: gap, width: 4, default: 1 } ]")}knobs: { env: [ { name: deep, type: int, default: 2 } ], test: [ { name: own, width: 1, default: 0 } ] }\n`);
    const IDLE = "{ name: idle, width: 8, default: 0 }";
    const MODE = "{ name: mode, enum: { slow: 0, fast: 1 }, default: slow }";
    const flat = ({ jb = `[ ${IDLE}, ${MODE} ]`, name = "jb", top = "", test = "t1", values = "", port = "", run = "", rest = "" }) =>
      `${HEAD}agents:\n${AG(name, jb, port)}${AG("ab")}${top && `knobs: ${top}\n`}tests: [ { name: ${test}${values && `, knobs: ${values}`} } ]\n${run && `regress: { runs: [ { name: r1, test: ${test}, plusargs: ${run} } ] }\n`}${rest}`;
    const field = (...all) => all.map((f) => flat({ jb: `[ { name: x, ${f} } ]` }));
    const named = (...all) => all.map((n) => flat({ jb: `[ { name: ${n}, width: 8, default: 0 } ]` }));
    const beside = (...all) => all.map((n) => flat({ jb: `[ { name: ${n}, width: 8, default: 0 }, ${MODE} ]` }));
    const values = (...all) => all.map((v) => flat({ values: v }));
    const runs = (...all) => all.map((run) => flat({ run }));
    const comp = (vals, left = "left", own = `[ ${IDLE} ]`) =>
      `${HEAD}layout: packaged\nagents:\n${AG("jb", own)}subenvs: [ { name: ${left}, config: blk.yaml }, { name: right, config: blk.yaml } ]\ntests: [ { name: t1, knobs: ${vals} } ]\n`;
    // (blocks with one field each, whose name meets a class of its own block once it is there twice)
    const BLK = (agents) => `project: { name: blk }\ndut: { name: blk, combinational: true }\nagents:\n${agents}`;
    put("merged.yaml", BLK(AG("ry").replace("{ name: ry", "{ <<: { knobs: [ { name: gap, width: 4, default: 1 } ] }, name: ry")).replaceAll("blk", "bly"));
    const twice = (name, files = ["_x", "_x"]) => {
      const text = (agent) => BLK(AG(agent, `[ { name: ${name}, width: 4, default: 0 } ]`));
      put(`${name}_x.yaml`, text("rx"));
      put(`${name}_y.yaml`, text("ry").replaceAll("blk", "bly"));
      return `${HEAD}layout: packaged\nsubenvs: [ { name: left, config: ${name}${files[0]}.yaml }, { name: right, config: ${name}${files[1]}.yaml } ]\n`;
    };
    const instance = (name, top) =>
      flat({ jb: "", top }).replace(AG("ab"), "").replace("sequence_item: jb_item,", `sequence_item: jb_item, parameters: [ { name: W, default: 8 } ], instances: [ { name: ${name}, values: { W: 8 } }, { name: b, values: { W: 4 } } ],`);
    const TESTS = `{ test: [ ${IDLE} ] }`;
    const labelled = (label, top, rest = "") => flat({ jb: "", top, rest, port: `, enum: { ${label}: 0, z: 1 }` });
    const MERGED = "[ { <<: [ { <<: &w { width: 2, default: 1 } }, { width: 5 } ], name: gap }, { <<: *w, name: idle, width: 8 } ]";
    const places = {
      "a word that is none to quick-uvm": [
        ...named("off", "'off'", "yes", "y", ".inf", "inf", "010"),
        ...field("width: 8, default: !!int 010", "width: 2, default: !!int 010", "width: 8, default: !!bool yes", "width: 8, default: !!str 7", "width: 8, default: !!int '010'"),
        ...field("width: 8, default: 0, description: 2026-12-31", "width: 8, default: 0, description: '2026-12-31'", "width: 8, default: 0, description: 99999999999999999999", "width: 8, default: 0, description: since 2026-12-31"),
        ...field("enum: { .inf: 1, z: 0 }, default: z", "enum: { .nan: 1, z: 0 }, default: z", "enum: { inf: 1, z: 0 }, default: z"),
        flat({ jb: "[ &k { name: x, width: 8, default: *k } ]" }),
      ],
      "a name that the fields of other files or a generated class have": [
        instance("test", TESTS), instance("tests", TESTS), instance("test", `{ env: [ ${IDLE} ] }`), instance("test", ""),
        ...["duo_plusargs", "duo_test_cfg", "duo_other"].flatMap((l) => ["", TESTS, `{ env: [ ${IDLE} ] }`].flatMap((top) => [labelled(l, top), labelled(l, top, "layout: packaged\n")])),
        // (the two classes of the tests are in another package than the port's, in a composition)
        ...["duo_plusargs", "duo_test_cfg"].map((l) => labelled(l, TESTS, "layout: packaged\nsubenvs: [ { name: left, config: blk.yaml }, { name: right, config: blk.yaml } ]\n")),
        comp("{}", "duo_plusargs", ""), comp("{}", "duo_plus", ""),
        ...["left_rx_cfg", "left_rx_if", "right_rx_cfg", "left_rx_driver", "left_blk_env_cfg"].map((n) => twice(n)),
        twice("left_rx_cfg", ["_x", "_y"]),
      ],
      "a declaration": [
        ...field("width: 8, default: 255", "width: 8, default: 256", "width: 8, default: -1", "width: 8", "width: 8, default: ~", "width: 8, default: '0x1f'", "width: 8, default: 2.5"),
        ...field("width: 64, default: 0xFFFFFFFFFFFFFFFF", "width: 64, default: 18446744073709551616", "width: 65, default: 0", "width: 0, default: 0", "width: 010, default: 255", "width: 1e1, default: 0"),
        ...field("type: int, default: -2147483648", "type: int, default: -2147483649", "type: int, default: '-0x2'", "type: int, default: '+0x2'", "type: bit, default: 0"),
        ...field("default: 0", "width: 8, type: int, default: 0", "width: 8, default: 0, min: 3", "width: 8, enum: ~, default: 0"),
        ...field("enum: { a: 0, b: 1 }, default: b", "enum: { a: 0, b: 1 }, default: 1", "enum: { a: 1, b: 1 }, default: a", "enum: { a: 2147483647 }, default: a", "enum: { a: 2147483648 }, default: a", "enum: {}, default: a"),
        ...field("enum: { 'on': 1 }, default: 'on'", "enum: { on: 1 }, default: 'on'", "enum: { begin: 1 }, default: begin"),
        ...field("width: 8, default: 0, description: 'clocks: # of them'", "width: 8, default: 0, description: 'pragma quickuvm custom x begin'", "width: 8, default: 0, description: 5"),
      ],
      "a name": [
        ...named("gap", "copy", "is_active", "vif", "jb_cfg", "ab_cfg", "jb_if", "uvm_x", "UVM_x", "class", "BODY", "type_id", "set_name", "on", "'1x'", "env", "test"),
        ...beside("mode", "mode_e", "fast", "slower"),
        flat({ jb: "[ { name: p, enum: { BODY: 0 }, default: BODY } ]" }), flat({ jb: "[ { name: p, enum: { body: 0 }, default: body } ]" }),
        flat({ jb: `[ ${MODE}, { name: kind, enum: { fast: 1 }, default: fast } ]` }),
        flat({ top: `{ env: [ { name: kind, enum: { fast: 0 }, default: fast } ] }` }), // another class
        flat({ top: "{ env: [ { name: jb_cfg, width: 1, default: 0 } ] }" }), flat({ top: "{ test: [ { name: jb_cfg, width: 1, default: 0 } ] }" }),
        flat({ top: "{ env: [ { name: test_cfg, width: 1, default: 0 } ] }" }), flat({ top: `{ env: [ { name: test_cfg, width: 1, default: 0 } ], test: [ ${IDLE} ] }` }),
        flat({ port: ", enum: { fast: 1, z: 7 }" }), flat({ port: ", enum: { fast: 2, z: 7 }" }),
        flat({ name: "test" }), flat({ name: "test", jb: "" }), flat({ name: "env" }), flat({ name: "tests" }),
        flat({ test: "duo_plusargs" }), flat({ test: "duo_plusargs", jb: "" }), flat({ test: "Duo_Plusargs" }), flat({ test: "duo_test_cfg" }), flat({ test: "duo_test_cfg", top: `{ test: [ ${IDLE} ] }` }),
        flat({ rest: "analysis: { scoreboards: [ { name: duo_plusargs, source: jb } ] }\n" }), flat({ jb: "", rest: "analysis: { scoreboards: [ { name: duo_plusargs, source: jb } ] }\n" }),
      ],
      "a shape": [
        ...["[]", "{}", "{ idle: 3 }", "~", "5", "[ ~ ]", "[ idle ]"].map((jb) => flat({ jb })),
        ...["[]", "{}", `[ ${IDLE} ]`, "{ agent: [] }", "5", "{ env: [] }", "{ env: {} }", "{ env: 5 }"].map((top) => flat({ top })),
        `${HEAD}kind: vip\nlayout: packaged\nagents:\n${AG("jb", `[ ${IDLE} ]`)}`.replace(/^dut.*\n/m, ""),
        `${HEAD}kind: vip\nlayout: packaged\nagents:\n${AG("jb")}knobs: { env: [ ${IDLE} ] }\n`.replace(/^dut.*\n/m, ""),
      ],
      "a value of a test": values(
        "{ jb.idle: 0x1F, jb.mode: fast }", "{ jb.idle: 256 }", "{ jb.idle: }", "{ jb.idle: true }", "{ jb.mode: 1 }", "{ jb.mode: Fast }", "{ jb.nope: 1 }", "{ idle: 1 }", "{ ab.idle: 1 }",
        "{ jb: { idle: 3 } }", "{ jb.idle: [ 1 ] }", "{ knob.jb.idle: 1 }", "[]", "{}", "[ jb.idle ]", "5"
      ),
      "a plusarg of a run": runs("{ knob.jb.idle: 7, FAST: 1 }", "{ knob.jb.idle: 700 }", "{ knob.jb.mode: fast }", "{ knob.jb.nope: 1 }", "{ knob.knob.jb.idle: 1 }", "{ knob: 1 }", "{ jb.idle: 1 }", "{ Knob.jb.mode: fast }", "{ KNOB: 1 }"),
      "a merge key": [
        // on another agent, and under a test: one that brings the values, one that holds another
        ...["{ jb.idle: 255 }", "{ jb.idle: 256 }", "{ jb.gap: 3 }", "{ jb.gap: 4 }"].flatMap((given) => [
          flat({ jb: MERGED, values: given }).replace("{ name: ab", "{ <<: { active: true }, name: ab"),
          flat({ jb: MERGED }).replace("name: t1", `<<: { knobs: ${given} }, name: t1`),
          flat({ jb: MERGED }).replace("name: t1", `<<: [ { <<: { knobs: ${given} } }, { knobs: { jb.nope: 1 } } ], name: t1`),
        ]),
        ...[`[ ${IDLE} ]`, "[ { name: vif, width: 8, default: 0 } ]"].map((jb) => flat({ jb: "", values: "{ jb.idle: 7 }" }).replace("{ name: jb", `{ <<: { <<: { knobs: ${jb} } }, name: jb`)),
      ],
      "a composition": [
        comp("{ left.rx.gap: 15, right.deep: -1, jb.idle: 3 }"), comp("{ left.rx.gap: 16 }"), comp("{ left.env.deep: 1 }"), comp("{ left.test.own: 1 }"), comp("{ rx.gap: 1 }"),
        comp("{ left.ry.gap: 15 }").replace("config: blk.yaml", "config: merged.yaml"), // (read by quick-uvm, unknown here)
        comp("{ left.nope: 1 }"), comp("{}", "env"), comp("{}", "test"), comp("{}", "test", ""), comp("{}", "tests"), comp("{}", "duo_plusargs"),
      ],
    };
    const cases = Object.entries(places).flatMap(([place, texts]) => texts.map((text) => ({ place, text })));
    const theirs = py(
      `
import sys, json, pathlib
from quick_uvm.models import ProjectConfig
out = []
for i, text in enumerate(json.load(sys.stdin)):
    f = pathlib.Path(f"case{i}.yaml"); f.write_text(text, encoding="utf-8")
    try: ProjectConfig.from_yaml(f); out.append(None)
    except Exception as e: out.append(str(e))
print(json.dumps(out))`,
      JSON.stringify(cases.map((c) => c.text))
    );
    const block = read(readFileSync(blk, "utf8"));
    const ours = cases.map(({ text }) => {
      const cfg = read(text);
      const blocks = Object.fromEntries((cfg.subenvs ?? []).map((s) => [s.name, ops.blockConfig(readFileSync(join(ws, s.config), "utf8"))]));
      return [...k.knobProblems(cfg, blocks), ...k.nameProblems(cfg, blocks)].map((p) => p.why);
    });
    assert.deepEqual(
      cases.flatMap(({ place, text }, i) => ((theirs[i] !== null) === ours[i].length > 0 ? [] : [{ place, text, theirs: theirs[i]?.slice(0, 400) ?? "generates", ours: ours[i] }])),
      []
    );
    const legal = theirs.filter((t) => t === null).length;
    for (const place of Object.keys(places)) {
      const mine = cases.flatMap((c, i) => (c.place === place ? [theirs[i] === null] : []));
      assert.ok(mine.includes(true) && mine.includes(false), `${place}: a refusal and a legal neighbour`);
    }

    // (2) ---- what the gestures write, and what `resolve` says of it
    const same = (name, text, blocks) => {
      const file = put(name, text);
      const g = quickUvm(["generate", "-c", file, "-o", join(ws, `tb_${name}`)], ws);
      assert.equal(g.status, 0, `${name}: ${(g.stdout + g.stderr).slice(-900)}\n${text}`);
      const r = quickUvm(["resolve", "-c", file], ws);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const answer = JSON.parse(r.stdout).configuration;
      const cfg = read(text);
      const view = k.knobView(cfg, blocks);
      assert.deepEqual(k.knobProblems(cfg, blocks), []);
      assert.deepEqual(view.unread, []);
      const form = (f) => (f.enum ? Object.keys(f.enum) : f.width ?? f.type);
      const byName = (a, b) => (a.name < b.name ? -1 : 1);
      assert.deepEqual(
        view.containers.filter((c) => c.fields.length).map((c) => ({
          name: c.name, kind: c.kind, from: c.from, cls: c.cls,
          fields: c.fields.map((f) => [f.address, f.form.kind === "enum" ? [...f.form.labels] : f.form.width ?? "int", k.knobValue(f.form, f.knob.default)]),
        })).sort(byName),
        answer.containers.map((c) => ({
          name: c.name, kind: c.kind, from: c.declared_in, cls: c.objects[0].class,
          fields: c.fields.map((f) => [f.address, form(f), f.default]),
        })).sort(byName),
        name
      );
      assert.deepEqual(
        Object.fromEntries((cfg.tests ?? []).map((t) => [t.name, Object.fromEntries(Object.entries(t.knobs ?? {}).map(([a, v]) => [a, k.knobValue(view.fields.get(a).form, v)]))])),
        Object.fromEntries((cfg.tests ?? []).map((t) => [t.name, answer.tests[t.name]])),
        name
      );
      return view.fields.size;
    };
    const dut = (module) => ({ module, clock: null, reset: null, resetActiveLow: true, combinational: true });
    const fields = (t, agent) => {
      t = ops.addKnob(t, agent, { name: "idle", width: 8, default: "0x10", description: "clocks: between items" });
      return ops.addKnob(t, agent, { name: "mode", enum: { slow: 0, on: 1, fast: "7" }, default: "on" });
    };
    const agent = (name) => ({ name, inputs: [{ name: `${name}_i`, width: 8 }], outputs: [{ name: `${name}_o`, width: 8 }] });
    let t = ops.createAgent(ops.createAgent(ops.setDut(ops.newConfigText("one"), dut("one")), agent("jb")), agent("ab"));
    t = fields(t, "jb");
    t = ops.addKnob(t, "env", { name: "big", width: 64, default: "18446744073709551615" });
    t = ops.addKnob(t, "test", { name: "rounds", type: "int", default: -3 });
    for (const name of ["long_test", "short_test"]) {
      t = ops.addTest(t, name);
    }
    t = ops.setTestKnob(t, "long_test", "jb.idle", "0xFF");
    t = ops.setTestKnob(t, "long_test", "jb.mode", "on");
    t = ops.setTestKnob(t, "short_test", "env.big", "9223372036854775808");
    t = ops.setTestKnob(t, "short_test", "test.rounds", "-7");
    t += "regress: { runs: [ { name: quick, test: long_test, plusargs: { knob.jb.idle: 1 } }, { name: other, test: long_test, plusargs: { knob.jb.idle: 1, FAST: 1 } } ] }\n";
    let compared = same("one.quickuvm.yaml", t);
    // what the bench will print of them is what the results read from a log (`parseSimLog`):
    // the lines are made from the texts of the generated class, one field in three each way
    const og = quickUvm(["generate", "-c", join(ws, "one.quickuvm.yaml"), "-o", join(ws, "tb_one")], ws);
    assert.equal(og.status, 0, (og.stdout + og.stderr).slice(-900));
    const printer = readFileSync(listFiles(join(ws, "tb_one")).find((f) => /[\\/]one_plusargs\.svh$/.test(f)), "utf8");
    const filled = (format, ...args) => args.reduce((to, a) => to.replace(/%(?:s|0d)/, a), format);
    const [, id, said] = /`uvm_info\("(\w+)", \$sformatf\("([^"]+)", address, value, dflt, from\)/.exec(printer);
    const once = /> 0\) from = "([^"]+)";/.exec(printer)[1];
    const from = ["", once, filled(/> 1\) from = \$sformatf\("([^"]+)", from,/.exec(printer)[1], once, 2)];
    const printed = [...printer.matchAll(/^    line\("([^"]+)",/gm)].map((m) => m[1]);
    assert.deepEqual([...printed].sort(), [...k.knobView(read(t)).fields.keys()].sort());
    const log = printed.map((a, i) => `UVM_INFO tb/one_plusargs.svh(9) @ 0: reporter [${id}] ${filled(said, a, 1, 1, from[i % 3])}\n`).join("");
    const { read: mark, ...printedFields } = k.parseSimLog(`${log}UVM_INFO @ 5: reporter [X] after\n`).fields;
    assert.equal(typeof mark, "string");
    assert.deepEqual(printedFields, {
      values: printed.map((address, i) => ({ address, value: "1", dflt: "1", given: i % 3 })).filter((v) => v.given),
      atDefault: printed.filter((_, i) => i % 3 === 0).length,
    });
    // ... and after the gestures that move and drop addresses
    let u = ops.renameKnobValue(ops.renameKnob(ops.renameAgent(t, "jb", "taster"), "taster", "idle", "gap"), "taster", "mode", "on", "turbo");
    u = ops.editKnob(ops.setTestKnob(u, "short_test", "env.big", null), "env", "big", { form: { type: "int" }, default: -9 });
    compared += same("two.quickuvm.yaml", u);
    u = ops.removeKnob(u, "taster", "gap");
    assert.deepEqual(ops.parseQuvm(u).regress.runs.map((r) => r.name), ["other"]);
    compared += same("three.quickuvm.yaml", u);
    compared += same("four.quickuvm.yaml", ops.removeAgent(u, "taster"));
    const refused = (text, re) => {
      const r = quickUvm(["generate", "-c", put("refused.quickuvm.yaml", text), "-o", join(ws, "tb_refused")], ws);
      assert.notEqual(r.status, 0);
      assert.match(r.stdout + r.stderr, re);
    };
    // what is taken away from an entry that merges another (`<<`): the file stays legal, and
    // no value comes, or stays, that the gesture does not say
    {
      const given = (text) => {
        const file = put("taken.quickuvm.yaml", text);
        const r = quickUvm(["resolve", "-c", file], ws);
        assert.equal(r.status, 0, `${(r.stdout + r.stderr).slice(-900)}\n${text}`);
        return JSON.parse(r.stdout).configuration.tests;
      };
      const first = "&t1 { name: t1, knobs: { jb.idle: 7, jb.gap: 3 } }";
      const tests = (...list) => flat({ jb: `[ ${IDLE}, { name: gap, width: 4, default: 0 } ]`, top: `{ env: [ ${IDLE} ] }` }).replace("{ name: t1 }", list.join(", "));
      const own = tests(first, "{ <<: *t1, name: t2, knobs: { jb.gap: 5 } }", "{ <<: *t1, name: t3 }", "{ name: t4, knobs: { <<: { jb.gap: 1 }, jb.idle: 2 } }");
      const all = { t1: { "jb.idle": 7, "jb.gap": 3 }, t2: { "jb.gap": 5 }, t3: { "jb.idle": 7, "jb.gap": 3 }, t4: { "jb.gap": 1, "jb.idle": 2 } };
      const without = (name, of = all) => Object.fromEntries(Object.entries(of).map(([test, v]) => [test, Object.fromEntries(Object.entries(v).filter(([a]) => a !== name))]));
      const values = (answer) => Object.fromEntries(Object.entries(answer).map(([test, v]) => [test, Object.fromEntries(Object.entries(v).map(([a, x]) => [a, Number(x)]))]));
      assert.deepEqual(values(given(own)), all, "the control: what quick-uvm takes from the merge keys");
      assert.deepEqual(values(given(ops.setTestKnob(own, "t2", "jb.gap", null))), { ...all, t2: {} });
      assert.deepEqual(values(given(ops.removeKnob(own, "jb", "gap"))), without("jb.gap"));
      assert.deepEqual(values(given(ops.removeKnob(own, "jb", "idle"))), without("jb.idle"));
      assert.deepEqual(values(given(ops.removeAgent(own, "jb"))), { t1: {}, t2: {}, t3: {}, t4: {} });
      const inMerge = flat({ values: "{ env.deep: 1 }", top: "{ <<: { env: [ { name: deep, width: 4, default: 0 } ] } }" });
      assert.deepEqual(values(given(inMerge)), { t1: { "env.deep": 1 } });
      assert.throws(() => ops.addKnob(inMerge, "env", { name: "wide", width: 1, default: 0 }), /merge key/);
      refused(inMerge.replace("deep, width: 4, default: 0 } ] }", "deep, width: 4, default: 0 } ] }, env: [ { name: wide, width: 1, default: 0 } ]"), /env\.deep/); // what it would have written
    }
    refused(t.replace("width: 8, default: 0x10", "width: 4, default: 0x1"), /jb\.idle/); // what `editKnob` refuses
    assert.throws(() => ops.editKnob(t, "jb", "idle", { form: { width: 4 }, default: 1 }), /jb\.idle/);

    // a composition: one block twice
    let c = ops.createSubenvs(ops.createAgent(ops.setDut(ops.newConfigText("sys"), dut("sys")), agent("bus")), [
      { name: "left", config: "blk.yaml", params: {} }, { name: "right", config: "blk.yaml", params: {} },
    ]);
    const blocks = { left: block, right: block };
    c = fields(c, "bus");
    c = ops.addTest(c, "t1", { blocks });
    c = ops.setTestKnob(c, "t1", "left.rx.gap", 7, { blocks });
    c = ops.setTestKnob(c, "t1", "right.deep", -8, { blocks });
    c = ops.setTestKnob(c, "t1", "bus.mode", "fast", { blocks });
    assert.throws(() => ops.setTestKnob(c, "t1", "left.rx.gap", 16, { blocks }), /0 to 15/);
    compared += same("sys.quickuvm.yaml", c, blocks);
    const west = ops.renameSubenv(c, "left", "west", { blocks });
    assert.match(west, /west\.rx\.gap: 7/);
    compared += same("west.quickuvm.yaml", west, { west: block, right: block });

    // an agent of a VIP: its fields are in the manifest
    const v = fields(ops.createAgent("project: { name: iovip }\nkind: vip\nlayout: packaged\n", agent("io")), "io");
    const vg = quickUvm(["generate", "-c", put("vip.quickuvm.yaml", v), "-o", join(ws, "vip")], ws);
    assert.equal(vg.status, 0, (vg.stdout + vg.stderr).slice(-900));
    const manifest = listFiles(join(ws, "vip")).find((f) => f.endsWith(".qvip"));
    const key = k.vipKey("io");
    const vip = { [key]: { agents: [ops.vipAgentConfig(readFileSync(manifest, "utf8"), "io")] } };
    let b = ops.addVipAgent(ops.setDut(ops.newConfigText("uses"), dut("uses")), "io", `vip/${basename(manifest)}`);
    b = ops.setTestKnob(ops.addTest(b, "t1"), "t1", "io.mode", "fast", { blocks: vip });
    compared += same("uses.quickuvm.yaml", b, vip);
    assert.throws(() => ops.setTestKnob(b, "t1", "io.idle", 256, { blocks: vip }), /0 to 255/);

    ops.setGeneratorVersion(GEN);
    console.log(`  ok    the declared configuration fields: ${cases.length} shapes judged as quick-uvm judges them (${legal} legal); ${compared} fields of 8 benches written by the gestures are those \`resolve\` lists`);
  }
}

console.log("the end-to-end flow (yamlops -> quick-uvm generate) is green");
