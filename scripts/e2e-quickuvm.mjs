// End-to-end validation of the phase 2 flow (the criterion from docs/06): from a
// DUT in examples/ to a generated QuickUVM testbench, exclusively through the mutations
// that the extension's actions would produce (yamlops) — no hand-written YAML.
// Requires quick-uvm installed (or importable via python): npm run test:e2e
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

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

// A few rules hold only for the generators before a fix (src/quickuvm.ts): the
// extension says the installed generator's version to them, and so does this
// script — the legs that ask "does the wall match the generator" (scenario 21)
// are then asked of THIS generator, in the direction that is true for it.
const GEN = ops.parseGeneratorVersion(quickUvm(["--version"]).stdout ?? "");
ops.setGeneratorVersion(GEN);
console.log(`  (quick-uvm ${GEN ?? "of an unknown version: the oldest rules apply"})`);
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
  assert.ok(!/low\b/.test(bareCov), "the bare entry should have no named bins");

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

  // MUTATION PROOF — the lint is what catches the old shape. The same bench
  // without `reset: {external: true}` (what every earlier Architect wrote):
  // quick-uvm 1.1.0 still exits 0 and the lint names the dangling reference. The
  // fix released in quick-uvm 1.2.0 (arcadie-cracan/QuickUVM#119) INFERS the
  // top-driven reset for this shape — then the bench is the same as the one
  // above and the lint is clean; a generator that refuses the config instead is
  // accepted too. All three are told apart here, so this test says which
  // generator it ran against.
  const oldShape = ops.setResetDomainField(text, "rst_n", "external", false);
  assert.equal(ops.parseQuvm(oldShape).reset, undefined, "the old shape has no `reset:` block");
  const od = mkdtempSync(join(tmpdir(), "quickuvm-e2e-oldreset-"));
  writeFileSync(join(od, "m.quickuvm.yaml"), oldShape);
  const r = quickUvm(["generate", "-c", join(od, "m.quickuvm.yaml"), "-o", join(od, "tb")], od);
  const bad = r.status === 0 ? lintDutConnections(join(od, "tb")).problems : [];
  if (r.status === 0 && bad.length === 0) {
    const inferred = readFileSync(join(od, "tb", "tb_top.sv"), "utf8");
    assert.match(inferred, /^\s*logic rst_n;/m, "clean, but nobody declares the reset net");
    assert.match(inferred, /rst_n = 1'b1;\s*\/\/ deassert/, "clean, but nobody drives the reset");
    console.log("  ok    reset: the old shape (no external) — the generator INFERS the top-driven reset (fixed upstream)");
  } else if (r.status === 0) {
    assert.equal(bad.length, 1, `the lint should name exactly the reset:\n${bad.join("\n")}`);
    assert.match(bad[0], /\.rst_n\(cmd_if_inst\.rst_n\).*cmd_if\.sv declares no signal `rst_n`/);
    console.log("  ok    reset: the old shape (no external) — the generator exits 0, the lint names the dangling reference");
  } else {
    console.log("  ok    reset: the old shape (no external) is REFUSED by the generator (fixed upstream)");
  }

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
  if (rr.status === 0) {
    assert.match(lintDutConnections(join(rd, "tb")).problems.join("\n"), /\.rst_n\(a_if_inst\.rst_n\)/);
  }
  assert.throws(() => ops.setResetDomainField(rp, "rst_n", "external", true), /reset_port/);
  generate("reset_port_cleared", ops.clearDutReset(rp), ["a_if.sv", "tb_top.sv"]);
  console.log("  ok    reset: reset_port — the default dut.reset dangles, clearDutReset repairs it");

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
  // mutation proof: the same selftest WITH the flag — the cascade is load-bearing
  // on 1.1.0, where the generator hangs the bench instead of driving the reset
  const stuck = selftest + "reset: { external: true }\n";
  const xd = mkdtempSync(join(tmpdir(), "quickuvm-e2e-selftest-ext-"));
  writeFileSync(join(xd, "m.quickuvm.yaml"), stuck);
  const xr = quickUvm(["generate", "-c", join(xd, "m.quickuvm.yaml"), "-o", join(xd, "tb")], xd);
  if (xr.status === 0 && drivesReset(xd)) {
    assert.ok(waits(xd), "the top drives a reset no driver waits on");
    console.log("  ok    reset: selftest — the selftest top generates the reset (fixed upstream)");
  } else if (xr.status === 0) {
    const xtop = topOf(xd);
    assert.ok(waits(xd), "expected the driver to wait on vif.rst_n");
    assert.match(xtop, /a_if a_if_inst \(clk\);/, "expected the top to leave rst_n unconnected");
    console.log("  ok    reset: selftest — no external (with it: drivers wait on a reset the top never connects)");
  } else {
    console.log("  ok    reset: selftest — no external (the generator now refuses the pair itself)");
  }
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
  // the hazard itself, locked: the same bench with the PLAIN mapping (no
  // `external` — a hand-written or pre-D25 config) has no reset on quick-uvm
  // 1.1.0. A generator that infers the top-driven reset wires it; both are told
  // apart, so this says which generator it ran against.
  const plain = ops.setResetDomainField(mapped, "rst_n", "external", false);
  assert.equal(ops.parseQuvm(plain).reset, undefined);
  const plainTop = tbTop(generate("tpl_shared_reset_plain", plain, ["tb_top.sv"]));
  if (/\.rst_n\(rst_n\)/.test(dutOf(plainTop))) {
    console.log("  ok    templates: a plain reset mapping under a clock list — the generator INFERS the top-driven reset (fixed upstream)");
  } else {
    assert.doesNotMatch(dutOf(plainTop), /rst_n/, "the DUT's reset is connected to something else");
    console.log("  ok    templates: a plain reset mapping under a clock list — NO reset is generated (resetAsList and the Signals view's warning stay)");
  }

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

  // --- WHERE WHAT `resolve` REPORTS IS NOT GENERATED (adversarial review, Nov
  // 2026). quick-uvm 1.2.0 reports sbd + a collector on agents[0] for ANY bench
  // without `analysis:`; on a replicated agent, a VIP and a composition the
  // generator generates neither, and REFUSES both once declared — keeping the
  // reported set there turned a bench that generated into one that does not.
  // `inferenceIsReal` fences those shapes off (no ghost, no materialise offer,
  // the plain gesture). Each lock below has four legs; the day quick-uvm wires
  // one of these shapes, a leg fails and says which.
  //
  // The over-report is QuickUVM#121, fixed in quick-uvm 1.3.0, which reports
  // nothing inferred on these shapes; so leg 2 accepts BOTH answers and says which one
  // it met: the fence is needed for 1.2.0 and older, and harmless after — it
  // stays as long as those versions are supported. What 1.2.0 reported is
  // written down here (`legacy`) so that leg 4, the reason the fence exists,
  // keeps being checked whatever the installed generator answers.
  const overReporting = [];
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
    // 1. the fence knows the shape
    assert.equal(R.inferenceIsReal(cfg), false, `${label}: the fence does not know this shape`);
    assert.deepEqual(R.inferredComponents(resolveOf(text, extra), cfg), [], `${label}: a ghost would be drawn`);
    // 2. `resolve` either over-reports the shape (<= 1.2.0) or reports nothing
    //    inferred for it (QuickUVM#121 fixed) — never something else
    const reported = resolveOf(text, extra);
    const now = R.inferredComponents(reported).map((c) => c.id).sort();
    const legacyIds = [`cov:${agents[0]}`, `sb:sbd`];
    assert.ok(
      now.length === 0 || JSON.stringify(now) === JSON.stringify(legacyIds),
      `${label}: quick-uvm resolve reports ${JSON.stringify(now)} here — neither the old over-report nor nothing`
    );
    if (now.length) {
      overReporting.push(label);
    }
    // what 1.2.0 answered, whatever this generator answers
    const legacy = {
      ...reported,
      analysis: {
        mode: "implicit",
        scoreboards: [{ name: "sbd", source: agents[0], origin: "inferred" }],
        coverage: [{ agent: agents[0], origin: "inferred" }],
      },
    };
    // 3. the bench generates as it is, WITHOUT the components resolve reports
    const implicitGen = tryGen(text, extra);
    assert.equal(implicitGen.status, 0, `${label}: the implicit bench does not generate:\n${implicitGen.out.slice(-600)}`);
    for (const [what, re, only] of absent) {
      const hits = generated(implicitGen, re).filter((f) => !only || only.test(f));
      assert.deepEqual(hits, [], `${label}: the generator DOES generate ${what} now (${hits.join(", ")}) — the fence hides real components`);
    }
    // 4. the plain gesture generates; the set 1.2.0 reports, declared with it,
    //    is refused — and with a generator that reports nothing, nothing is kept
    if (!now.length) {
      const honest = R.keepOnFirstAnalysis(reported, agents, gesture);
      assert.deepEqual(
        [honest.known, honest.scoreboards, honest.coverage],
        [true, [], []],
        `${label}: the fixed generator's answer would still have something kept`
      );
    }
    const plan = R.keepOnFirstAnalysis(legacy, agents, gesture);
    assert.equal(plan.known, true, `${label}: the plan would not have been made`);
    assert.ok(plan.scoreboards.length + plan.coverage.length > 0, `${label}: nothing would have been kept`);
    const plain = tryGen(bare(text), extra);
    assert.equal(plain.status, 0, `${label}: the plain gesture no longer generates:\n${plain.out.slice(-600)}`);
    const kept = tryGen(keeping(text, plan), extra);
    assert.notEqual(kept.status, 0, `${label}: quick-uvm now ACCEPTS the reported set declared — it wires this shape, the fence may go`);
    assert.match(kept.out, wall, `${label}: it failed for a reason other than the shape's wall`);
  };

  // a replicated agent: per-replica scoreboards, no collector
  let rep = ops.setDut(ops.newConfigText("buf"), {
    module: "buf", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false,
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
    (t, plan) => ops.upgradeCoverage(ops.addCoverageKeeping(t, "rsp", plan), "rsp", "out_valid"),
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
  // a selftest is NOT fenced: it really generates the inferred scoreboard
  const selftest = ops.setBenchField(ops.setBenchField(base, "layout", "packaged"), "kind", "selftest");
  assert.equal(R.inferenceIsReal(ops.parseQuvm(selftest)), true);
  const stGen = tryGen(selftest);
  assert.equal(stGen.status, 0, `the selftest does not generate:\n${stGen.out.slice(-400)}`);
  assert.ok(generated(stGen, /\bsbd\b/).some((f) => /_env\.svh$/.test(f)), "a selftest no longer generates sbd: it should be fenced too");
  console.log(
    "  ok    where the implicit pair is not generated (replicas, vip, hybrid): fenced — the plain gesture generates, the pair declared is refused; " +
      (overReporting.length
        ? `this quick-uvm still over-reports ${overReporting.join(", ")} (QuickUVM#121)`
        : "this quick-uvm reports nothing inferred there (QuickUVM#121 fixed)")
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
    return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), dir: d };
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
  checkListings("docs/tutorial-candy-lovers-1-taster.md", taster, ["final", "cmodel"]);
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
  assert.match(code(td, "jb_monitor.svh"),
    /t\.sour = vif\.sour;\s*@vif\.cb1;\s*void'\(\$cast\(t\.taste, vif\.cb1\.taste\)\);/,
    "the generated monitor no longer samples the verdict one clock after the recipe");
  console.log("  ok    candy 1: enums, constraints, the three sequences, the test's selector and the cross are in the generated text");

  // the variation: the prediction in C — one more file, the DPI bridge
  const cd = generate("candy_taster_c", taster.cmodel, ["jelly_bean_taster_reference_model.c"]);
  assert.match(read(cd, "run.f"), /jelly_bean_taster_reference_model\.c/);
  console.log("  ok    candy 1: the C predictor generates its .c file and lists it in run.f");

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
    const dirs = { taster: td, taster_c: cd, subsystem: sd, registers: rd };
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
  }

  // ------------------------------------------ the walls, in both directions
  // (a) the sequence library's namespace: quick-uvm 1.3.0 exits 0 and writes ONE
  //     file for two sequences of the same name — the mutation refuses first
  const dupWall = sub.sequences.replace("- { name: three_beans, count: 3 }", "- { name: two_beans, count: 3 }");
  assert.notEqual(dupWall, sub.sequences);
  assert.throws(() => ops.addAgentSequence(sub.sequences, "jb2", { name: "two_beans", kind: "random" }),
    /already has a sequence/);
  const dup = refused(dupWall);
  if (dup.status === 0) {
    const pkg = read(dup.dir, "jelly_bean_taster_subsystem_tb_pkg.sv");
    assert.equal((pkg.match(/`include "two_beans\.svh"/g) ?? []).length, 2,
      "expected the one file to be included twice (the gap the mutation guards)");
    console.log("  ok    candy: one sequence name on two agents — the generator exits 0 and includes one file twice; the mutation refuses it");
  } else {
    console.log("  ok    candy: one sequence name on two agents is REFUSED by the generator (fixed upstream); the mutation refuses it too");
  }
  // (a2) a constraint typed WITH its closing `;`: the generator appends one, so the
  //      file's own makes `;;` — exit 0, an item that does not compile (QuickUVM#131).
  //      The mutation writes the rule without it: typed either way, the same text.
  {
    assert.equal(
      ops.setAgentPortField(taster.final, "jb", "flavor", "constraint", `${candy.FLAVOR_RULE};`),
      taster.final,
      "the flavor rule typed with a semicolon must be the rule the bench already has"
    );
    const byHand = taster.final.replace(`constraint: ${candy.FLAVOR_RULE}`, `constraint: ${candy.FLAVOR_RULE};`);
    assert.notEqual(byHand, taster.final, "the hand-written semicolon was not applied");
    // the repair of the `constraint-semicolon` finding brings the tutorial's text back
    assert.equal(ops.stripConstraintSemicolons(byHand), taster.final,
      "the repair of a hand-written semicolon must give back the bench the gestures write");
    const semi = refused(byHand);
    if (semi.status !== 0) {
      console.log("  ok    candy: a constraint that ends with ; is REFUSED by the generator (fixed upstream); the mutation writes it without");
    } else if (code(semi.dir, "jb_seq_item.svh").includes(`${candy.FLAVOR_RULE};;`)) {
      console.log("  ok    candy: a constraint that ends with ; — the generator exits 0 and renders ;; (it does not compile); the mutation writes it without");
    } else {
      assert.ok(code(semi.dir, "jb_seq_item.svh").includes(`${candy.FLAVOR_RULE};`), "the flavor rule is not in the generated item");
      console.log("  ok    candy: a constraint that ends with ; is rendered with ONE semicolon by the generator (fixed upstream); the mutation writes it without");
    }
  }
  // (a3) two agents whose enumerations share a value name: both `typedef enum` land
  //      in the flat bench's one package — exit 0, a package that does not compile
  //      (QuickUVM#130; compiled by hand, `*E,DUPIDN`). The mutation refuses the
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
    const declares = (f) => /\bAPPLE\s*=/.test(code(dup.dir, f));
    if (dup.status !== 0) {
      console.log("  ok    candy: one enum value name on two agents is REFUSED by the generator (fixed upstream); the mutation refuses it too");
    } else if (declares("jb1_seq_item.svh") && declares("jb2_seq_item.svh")) {
      const pkg = read(dup.dir, "jelly_bean_taster_subsystem_tb_pkg.sv");
      assert.ok(/`include "jb1_seq_item\.svh"/.test(pkg) && /`include "jb2_seq_item\.svh"/.test(pkg),
        "expected both item files in the bench's one package");
      console.log("  ok    candy: one enum value name on two agents — the generator exits 0 and declares it twice in one package (it does not compile); the mutation refuses it");
    } else {
      console.log("  ok    candy: one enum value name on two agents is no longer declared twice by the generator (changed upstream); the mutation still refuses it");
    }
  }
  // (a4) `num_items` is read on the FIRST test only: the default sequence is one
  //      class, rendered once (QuickUVM#132). The Tests section's Items row says so
  //      on every later test (`testItemsNote`) — which is true only while this holds.
  {
    let two = ops.setTestField(sub.agents, "jelly_bean_taster_subsystem_test", "num_items", 777);
    two = ops.setTestField(ops.addTest(two, "short_test"), "short_test", "num_items", 333);
    const cfg = ops.parseQuvm(two);
    assert.deepEqual(cfg.tests.map((t) => t.num_items), [777, 333], "the two counts were not written");
    assert.equal(ops.testItemsNote(cfg, 1).kind, "unused");
    const r = refused(two);
    assert.equal(r.status, 0, `a bench with two tests should generate:\n${r.out}`);
    const files = readdirSync(join(r.dir, "tb")).filter((f) => /\.svh?$/.test(f));
    const holding = (n) => files.filter((f) => new RegExp(`\\b${n}\\b`).test(code(r.dir, f)));
    assert.deepEqual(holding(777).sort(), ["jb1_seq.svh", "jb2_seq.svh"],
      "the first test's count should be the repeat count of both default sequences");
    if (holding(333).length === 0) {
      console.log("  ok    candy: num_items of a later test appears nowhere in the generated code — the Items row's note is true");
    } else {
      console.log(`  ok    candy: num_items of a later test is now READ by the generator (${holding(333).join(", ")}; changed upstream) — the Items row's note (testItemsNote) is stale`);
    }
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
  //      for the C predictor's own reason (probed on quick-uvm 1.3.0). A generator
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
    const accepted = [];
    /** a wall: refused by the mutation; by the generator too, or the leg says so */
    const cWall = (label, mutate, shape, re, files = {}, said = /predicts in C/) => {
      assert.throws(mutate, said, `${label}: the mutation should refuse it`);
      const r = refusedWith(shape, files);
      if (r.status !== 0) {
        assert.match(r.out, re, `${label}: refused for another reason:\n${r.out}`);
      } else {
        accepted.push(label);
      }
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

    // a field of the FIRST agent wider than 64 bits — by each gesture that makes one
    cWall("a 65-bit field (the width)",
      () => ops.setAgentPortWidth(toC(one), "a", "x", 65),
      inC(ops.setAgentPortWidth(one, "a", "x", 65)), WIDE);
    const widePin = { inputs: [], outputs: [], inouts: [{ name: "io", width: 65 }] };
    cWall("a 65-bit pin added to the agent",
      () => ops.addAgentPorts(toC(one), "a", widePin),
      inC(ops.addAgentPorts(one, "a", widePin)), WIDE);
    const noAgent = `${dutOnly}analysis:\n  scoreboards:\n    - { name: sb1, source: a, reference_model: { language: c } }\n`;
    const wideA = { name: "a", inputs: [{ name: "x", width: 65 }], outputs: [] };
    cWall("a first agent with a 65-bit field",
      () => ops.createAgent(noAgent, wideA),
      inC(ops.addScoreboard(ops.createAgent(dutOnly, wideA), { name: "sb1", source: "a" })), WIDE);
    // ... and by the agent in front of a wide one going away
    const wideSecond = ops.setAgentPortWidth(svBench(true, "b"), "b", "bx", 65);
    cLegal("a 65-bit field on the SECOND agent, the scoreboard's own source", toC(wideSecond));
    cWall("the first agent removed in front of a wide one",
      () => ops.removeAgent(toC(wideSecond), "a"),
      inC(ops.removeAgent(wideSecond, "a")), WIDE);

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

    console.log(
      accepted.length === 0
        ? "  ok    candy: a C predictor's walls outside the scoreboard (a wide field by 4 gestures, replicas, a composition x2) are refused by the mutations and by the generator; type, enum, a wide second agent and a selftest generate"
        : `  ok    candy: quick-uvm now GENERATES a C predictor on: ${accepted.join("; ")} (changed upstream) — those walls of cPredictorBlocker may go; the mutations still refuse them`
    );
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
  // an agent named so that one of its classes is a library sequence's: exit 0, one file
  assert.throws(() => ops.renameAgent(sub.sequences.replace("name: two_beans", "name: front_seq"), "jb2", "front"),
    /would generate a class "front_seq"/);
  const clash = refused(
    sub.sequences
      .replace("name: two_beans", "name: front_seq")
      .replace(/\bjb2\b/g, "front")
      .replace(/\bjb2_/g, "front_")
  );
  if (clash.status === 0) {
    const pkg = read(clash.dir, "jelly_bean_taster_subsystem_tb_pkg.sv");
    assert.equal((pkg.match(/`include "front_seq\.svh"/g) ?? []).length, 2,
      "expected the library sequence and the agent's default sequence to share one file");
    console.log("  ok    candy: an agent whose default sequence is a library sequence's name — the generator exits 0 with one file for both; the mutations refuse it");
  } else {
    console.log("  ok    candy: an agent whose default sequence is a library sequence's name is REFUSED by the generator (fixed upstream); the mutations refuse it too");
  }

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
    // second class of it (exit 0) — "Add test…" refuses the name on a RAL bench
    assert.throws(() => ops.addTest(reg.final, "reg_test"), /register model/);
    const twice = refused(reg.final.replace("- { name: recipe_reg_test }", "- { name: reg_test }"));
    if (twice.status === 0) {
      const pkg = read(twice.dir, "jelly_bean_reg_taster_tb_pkg.sv");
      assert.ok(/`include "reg_test\.svh"/.test(pkg) && /`include "jelly_bean_reg_taster_reg_test\.svh"/.test(pkg),
        "expected a declared test reg_test next to the generated register test of the same class name");
    }
    console.log("  ok    candy: a renamed agent's default sequence follows it into the virtual sequences (the bench generates); a test named reg_test is refused on a RAL bench");
  }

  // (e) the C predictor over a bench that is ALREADY generated (part 1, step 10):
  //     quick-uvm will not drop the `prediction_logic` section of the existing
  //     file when the user wrote in it — step 9's rule, which the reader of the
  //     part has written there — and the extension passes no --allow-drop, so
  //     "Generate testbench" fails until that file is removed, which is what the
  //     step says. A section never edited is replaced from quick-uvm 1.4.0 on
  //     (QuickUVM#139 records what was generated; #135), refused before it: both
  //     are asked, and the step's parenthesis says so.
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
      const c = existsSync(join(d, "tb", "jelly_bean_taster_reference_model.c"));
      return { refused: over.status !== 0 || !c, out, svh, gen, c: () => existsSync(join(d, "tb", "jelly_bean_taster_reference_model.c")) };
    };
    // the step's case: the rule of step 9 is in the section
    const mine = switchToC(true);
    if (mine.refused) {
      assert.match(mine.out, /prediction_logic[\s\S]*no home|allow-drop/, "the regeneration failed for another reason");
      rmSync(mine.svh);
      const again = mine.gen();
      assert.equal(again.status, 0, `after removing the file the bench should generate:\n${again.stdout}${again.stderr}`);
      assert.ok(mine.c());
    }
    // a section never edited: the parenthesis of the step
    const untouched = switchToC(false);
    const fixed = ops.generatorAtLeast(1, 4);
    if (!mine.refused) {
      console.log(`  ok    candy 1: on quick-uvm ${GEN} switching the predictor to C over a bench with step 9's rule regenerates as it is — the rule would be lost: re-read the step's warning`);
    } else if (fixed) {
      assert.ok(!untouched.refused, `quick-uvm ${GEN} refuses the switch over a section never edited — part 1 says 1.4.0 replaces it:\n${untouched.out.slice(-600)}`);
      console.log(`  ok    candy 1: on quick-uvm ${GEN} switching the predictor to C over a generated bench is refused while step 9's rule is in the section (without the old file it generates), and goes through over a section never edited`);
    } else {
      assert.ok(untouched.refused, `quick-uvm ${GEN} replaces a section never edited — part 1 says only 1.4.0 and later do`);
      console.log(`  ok    candy 1: on quick-uvm ${GEN} switching the predictor to C over a generated bench is refused, with step 9's rule in the section or not; without the old file it generates`);
    }
  }
}

// --- scenario 19 (Nov 2026): THE ONLY SCOREBOARD ON AN AGENT THAT IS NOT THE FIRST
// (QuickUVM#137). quick-uvm 1.3.0 types a sole single-stream scoreboard with the
// FIRST agent's item and connects the agent `source` names: exit 0, and the
// bench does not elaborate (Xcelium: *E,TYCMPAT). No simulator runs here, so the
// leg reads what a simulator would trip on — the item the predictor is typed
// with against the agent the environment connects. The `sb-source-not-first`
// finding rests on it, and its repair (`makeAgentFirst`) on the other half:
// the reordered bench is typed with the source's item. A generator that follows
// `source` prints another line: the finding may then go.
{
  const dut = { module: "cbox", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false };
  let two = ops.setDut(ops.newConfigText("cbox"), dut);
  two = ops.createAgent(two, { name: "a", inputs: [{ name: "ax", width: 4 }], outputs: [{ name: "ay", width: 4 }] });
  two = ops.createAgent(two, { name: "b", inputs: [{ name: "bx", width: 12 }], outputs: [{ name: "by", width: 12 }] });
  /** {item the predictor is typed with, agent whose port the env connects to the scoreboard} */
  const typing = (label, text) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-sbfirst-"));
    writeFileSync(join(d, "b.quickuvm.yaml"), text);
    const r = quickUvm(["generate", "-c", join(d, "b.quickuvm.yaml"), "-o", join(d, "tb")], d);
    assert.equal(r.status, 0, `${label}: should generate:\n${(r.stdout ?? "") + (r.stderr ?? "")}`);
    const files = listFiles(join(d, "tb"));
    const read = (re) => {
      const f = files.find((p) => re.test(basename(p)));
      assert.ok(f, `${label}: no generated file matches ${re}`);
      return readFileSync(f, "utf8");
    };
    const item = /uvm_subscriber\s*#\((\w+)\)/.exec(read(/^cbox_predictor\.svh$/))?.[1];
    const agent = /(\w+)_agnt\.ap\.connect\(sb1\.axp\)/.exec(read(/^cbox_env\.svh$/))?.[1];
    assert.ok(item && agent, `${label}: the predictor's type or the env's connection was not found`);
    return { item, agent };
  };
  const onB = ops.addScoreboard(two, { name: "sb1", source: "b" });
  assert.deepEqual(ops.soleScoreboardOffFirst(ops.parseQuvm(onB)), { index: 0, name: "sb1", source: "b", first: "a" });
  // the baseline: on the first agent the two agree
  assert.deepEqual(typing("on the first agent", ops.addScoreboard(two, { name: "sb1", source: "a" })),
    { item: "a_seq_item", agent: "a" });
  // the gap: typed with a's item, connected to b
  const gap = typing("on the second agent", onB);
  assert.equal(gap.agent, "b");
  // the repair: b first, typed with b's item
  const repaired = ops.makeAgentFirst(onB, "b");
  assert.equal(ops.soleScoreboardOffFirst(ops.parseQuvm(repaired)), null);
  assert.deepEqual(typing("the source agent moved first", repaired), { item: "b_seq_item", agent: "b" });
  if (gap.item === "a_seq_item") {
    console.log("  ok    the only scoreboard on the second agent is typed with the FIRST agent's item and connected to its source (QuickUVM#137: generates, does not elaborate); with the source agent moved first the two agree");
  } else {
    assert.equal(gap.item, "b_seq_item");
    console.log("  ok    the only scoreboard on the second agent is now typed with its SOURCE agent's item (QuickUVM#137 fixed upstream) — the sb-source-not-first finding is a FALSE error on this generator: limit it to the versions before the fix (1.3.0 stays supported), do not just drop it");
  }

  const gen = (text, files = {}) => {
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-sbfirst-"));
    writeFileSync(join(d, "b.quickuvm.yaml"), text);
    for (const [f, body] of Object.entries(files)) {
      writeFileSync(join(d, f), body);
    }
    const r = quickUvm(["generate", "-c", join(d, "b.quickuvm.yaml"), "-o", join(d, "tb")], d);
    return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), dir: d };
  };
  const withParams = (text, agent) => {
    const out = text.replace(`  - name: ${agent}\n`, `  - name: ${agent}\n    parameters: [ { name: W, default: 8 } ]\n`);
    assert.notEqual(out, text, `the parameters of ${agent} were not written`);
    return out;
  };
  const noAutoVseq = (text) => text.replace("project:", "auto_virtual_sequences: false\nproject:");
  const offFirst = (text) => ops.soleScoreboardOffFirst(ops.parseQuvm(text));

  // (b) the rule is SILENT where the generator refuses the file — "generates and
  //     does not elaborate" is never said about a bench that does not generate.
  //     Each must still be refused, or the silence hides the gap again.
  const accepted = [];
  for (const [label, text, why] of [
    ["an empty monitor", onB.replace("source: b }", 'source: b, monitor: "" }'), /unknown monitor agent/],
    ["a replicated agent next to a second one", ops.setAgentField(onB, "a", "replicas", 2), /SOLE agent/],
    ["a parameterized agent that is not the first", noAutoVseq(withParams(onB, "b")), /only the FIRST agent/],
  ]) {
    assert.equal(offFirst(text), null, `${label}: the rule should be silent`);
    const r = gen(text);
    if (r.status !== 0) {
      assert.match(r.out, why, `${label}: refused for another reason:\n${r.out.slice(-500)}`);
    } else {
      accepted.push(label);
    }
  }

  // (c) the WALL of the repair: only the first agent may be parameterized. The
  //     bench with a parameterized first agent generates (and has the gap); with
  //     the source agent in front of it the generator refuses it — so the
  //     mutation refuses the move and the finding offers no repair.
  const paramFirst = noAutoVseq(withParams(onB, "a"));
  assert.ok(offFirst(paramFirst), "the gap is reported on a parameterized first agent too");
  const pf = gen(paramFirst);
  assert.equal(pf.status, 0, `a parameterized first agent should generate:\n${pf.out.slice(-500)}`);
  assert.match(ops.agentFirstEffects(ops.parseQuvm(paramFirst), "b").blocker, /parameterized/);
  assert.throws(() => ops.makeAgentFirst(paramFirst, "b"), /parameterized/);
  // (the text the move would have written: the same bench, the agents created the other way round)
  let swapped = ops.setDut(ops.newConfigText("cbox"), dut);
  swapped = ops.createAgent(swapped, { name: "b", inputs: [{ name: "bx", width: 12 }], outputs: [{ name: "by", width: 12 }] });
  swapped = ops.createAgent(swapped, { name: "a", inputs: [{ name: "ax", width: 4 }], outputs: [{ name: "ay", width: 4 }] });
  swapped = noAutoVseq(withParams(ops.addScoreboard(swapped, { name: "sb1", source: "b" }), "a"));
  const sw = gen(swapped);
  if (sw.status !== 0) {
    assert.match(sw.out, /only the FIRST agent/, `refused for another reason:\n${sw.out.slice(-500)}`);
  } else {
    accepted.push("a parameterized agent behind the source agent (the wall of makeAgentFirst may go)");
  }
  console.log(
    accepted.length === 0
      ? "  ok    sb-source-not-first is silent on what the generator refuses (an empty monitor, replicas beside a second agent, a parameterized agent that is not the first), and the move is refused in front of a parameterized agent, as the generator refuses that bench"
      : `  ok    quick-uvm now GENERATES: ${accepted.join("; ")} (changed upstream) — soleScoreboardOffFirst / agentFirstEffects are silent or refuse there for nothing`
  );

  // (d) what a PLAIN test runs follows the first agent that sends stimulus once
  //     there is no auto virtual sequence — which a declared one turns off. The
  //     move changes it with nothing in the YAML diff to say so: the host asks
  //     first, on what `agentFirstEffects` predicts. Held here against the
  //     generator, both ways.
  const declared = ops.addVirtualSequence(onB, {
    name: "both", mode: "parallel",
    steps: [{ agent: "a", sequence: "a_seq" }, { agent: "b", sequence: "b_seq" }],
  });
  const plain = ops.parseQuvm(declared).tests[0].name;
  const startsOn = (label, text) => {
    const r = gen(text);
    assert.equal(r.status, 0, `${label}: should generate:\n${r.out.slice(-500)}`);
    const f = listFiles(join(r.dir, "tb")).find((p) => basename(p) === `${plain}.svh`);
    assert.ok(f, `${label}: no generated ${plain}.svh`);
    const at = /seq\.start\(e\.(\w+?)(?:_agnt\.sqr)?\)/.exec(readFileSync(f, "utf8"))?.[1];
    assert.ok(at, `${label}: the test's seq.start was not found`);
    return at;
  };
  assert.deepEqual(ops.agentFirstEffects(ops.parseQuvm(declared), "b").retargeted, { tests: [plain], from: "a", to: "b" });
  const was = startsOn("a declared virtual sequence", declared);
  const is = startsOn("a declared virtual sequence, moved", ops.makeAgentFirst(declared, "b"));
  // with the auto virtual sequence nothing is predicted, and nothing changes
  assert.equal(ops.agentFirstEffects(ops.parseQuvm(onB), "b").retargeted, null);
  assert.equal(startsOn("the auto virtual sequence", onB), "vsqr");
  assert.equal(startsOn("the auto virtual sequence, moved", repaired), "vsqr");
  if (was === "a" && is === "b") {
    console.log(`  ok    a test with no sequence of its own (${plain}) starts on the first agent that sends once a virtual sequence is declared: on a, and on b after the move — agentFirstEffects predicts it; with the auto virtual sequence it starts on the virtual sequencer in both orders`);
  } else {
    assert.equal(was, is, `the test moved from ${was} to ${is}, which agentFirstEffects did not predict`);
    console.log(`  ok    a plain test no longer follows the order of the agents (it starts on ${was} in both orders: changed upstream) — agentFirstEffects' retargeted tests, and the host's question, may go`);
  }

  // (e) a VIP agent is no reason for silence: its item comes from the VIP's
  //     package, the local agent's from its own — never one type (compiled
  //     once by hand, both ways round; here the generated types are read)
  {
    let vip = ops.setDut(ops.newConfigText("iovip"), { ...dut, module: "iovip" });
    vip = ops.createAgent(vip, { name: "io", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "dout", width: 8 }] });
    vip = ops.setBenchField(ops.setBenchField(vip, "layout", "packaged"), "kind", "vip");
    for (const tname of ops.parseQuvm(vip).tests.map((x) => x.name)) {
      vip = ops.removeTest(vip, tname);
    }
    const v = gen(vip);
    assert.equal(v.status, 0, `the VIP should generate:\n${v.out.slice(-500)}`);
    const manifest = listFiles(join(v.dir, "tb")).find((f) => f.endsWith(".qvip"));
    assert.ok(manifest, "the VIP emitted no manifest");
    let bench = ops.addVipAgent(ops.setDut(ops.newConfigText("cbox"), dut), "io", "vip/" + basename(manifest));
    bench = ops.createAgent(bench, { name: "b", inputs: [{ name: "bx", width: 12 }], outputs: [{ name: "by", width: 12 }] });
    bench = ops.addScoreboard(bench, { name: "sb1", source: "b" });
    assert.deepEqual(offFirst(bench), { index: 0, name: "sb1", source: "b", first: "io" });
    const d = mkdtempSync(join(tmpdir(), "quickuvm-e2e-sbfirst-vip-"));
    cpSync(join(v.dir, "tb"), join(d, "vip"), { recursive: true });
    writeFileSync(join(d, "b.quickuvm.yaml"), bench);
    const r = quickUvm(["generate", "-c", join(d, "b.quickuvm.yaml"), "-o", join(d, "tb")], d);
    assert.equal(r.status, 0, `the bench that consumes the VIP should generate:\n${(r.stdout ?? "") + (r.stderr ?? "")}`);
    const read = (re) => readFileSync(listFiles(join(d, "tb")).find((p) => re.test(basename(p))), "utf8");
    const item = /uvm_subscriber\s*#\((\w+)\)/.exec(read(/^cbox_predictor\.svh$/))?.[1];
    const agent = /(\w+)_agnt\.ap\.connect\(sb1\.axp\)/.exec(read(/^cbox_env\.svh$/))?.[1];
    assert.equal(agent, "b");
    assert.ok(item, "the predictor's type was not found");
    console.log(
      item === "b_seq_item"
        ? "  ok    with a VIP agent first, the only scoreboard is now typed with its source agent's item (QuickUVM#137 fixed upstream)"
        : `  ok    with a VIP agent first, the only scoreboard is typed with the VIP's item (${item}) and connected to the local agent b: the same gap, and sb-source-not-first reports it`
    );
  }
}

// --- scenario 20 (Nov 2026): TWO AGENTS THAT NAME ONE INTERFACE / SEQUENCE ITEM
// (QuickUVM#138). quick-uvm 1.3.0 writes one file per name — the second agent's
// over the first's — and exits 0; the bench does not compile (Xcelium:
// *E,DUPIDN / *E,NOTCLM, by hand). No compiler runs here: the leg reads the
// tell a fresh output folder shows, a `.bak.0` of a file written twice in ONE
// run. The `agent-name-shared` finding rests on it; its repair
// (`giveAgentOwnNames`) and the walls of `createAgent` / `renameAgent` on the
// other half: with names of its own the bench has both files and no backup.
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
    return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), files };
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

  const met = [];
  for (const [label, text, file, finding] of [
    ["one sequence item", hand("sequence_item: b_seq_item", "sequence_item: a_seq_item"), "a_seq_item.svh", "b.sequence_item=a_seq_item"],
    ["one interface", hand("interface: b_if", "interface: a_if"), "a_if.sv", "b.interface=a_if"],
  ]) {
    assert.deepEqual(shared(text), [finding], label);
    const r = gen(text);
    if (r.status === 0) {
      // one file for the two definitions, its first version kept as a backup
      assert.ok(r.files.includes(file), `${label}: no ${file}`);
      assert.ok(r.files.some((f) => f.startsWith(`${file}.bak`)),
        `${label}: ${file} was not written twice — the gap may be closed another way:\n${r.files.join(" ")}`);
      met.push(`${label}: exit 0, ${file} written twice`);
    } else {
      // a refusal counts as the fix only if it is ABOUT the shared name
      assert.match(r.out, new RegExp(file.replace(/\.svh?$/, "")),
        `${label}: refused for another reason:\n${r.out.slice(-500)}`);
      met.push(`${label}: REFUSED by the generator (fixed upstream)`);
    }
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
  console.log(`  ok    two agents that name ${met.join("; ")} (QuickUVM#138) — sharedAgentNames reports both, giveAgentOwnNames repairs them, createAgent / renameAgent refuse a taken name; an item named like another agent's interface is two files and is left alone`);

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
  // system ignores case — this machine, when it is Windows or macOS
  const cased = hand("interface: b_if", "interface: A_if");
  assert.deepEqual(ops.sharedAgentNames(ops.parseQuvm(cased)).map((x) => [x.field, x.name, x.otherName, x.caseOnly]),
    [["interface", "A_if", "a_if", true]]);
  const cr2 = gen(cased);
  assert.equal(cr2.status, 0, `names that differ by case should generate:\n${cr2.out.slice(-400)}`);
  const twice = cr2.files.some((f) => /^a_if\.sv\.bak/i.test(f));
  if (process.platform === "win32" || process.platform === "darwin") {
    assert.ok(twice, `on ${process.platform} A_if.sv and a_if.sv should be one file, written twice:\n${cr2.files.join(" ")}`);
    console.log(`  ok    interfaces a_if and A_if are ONE file on ${process.platform} (written twice, exit 0): the case-only finding is an error here`);
  } else {
    assert.ok(!twice, "on a case-sensitive file system the two are two files");
    console.log(`  ok    interfaces a_if and A_if are two files on ${process.platform}: the case-only finding is a warning here`);
  }
}

// --- scenario 22 (Nov 2026): THE GENERATED BODIES A REGENERATION LEAVES BEHIND.
// quick-uvm 1.3.0 keeps any marked section whose body differs from the freshly
// rendered one — and a body rendered for the PREVIOUS configuration differs
// exactly as a hand edit does: one agent, generate, a second agent, generate
// again, and tb_top still instantiates the DUT without the new agent's ports
// (exit 0). Where the new configuration has no such section, the same body is
// "hand edits with no home" and the generation is refused. The generator that
// writes `quickuvm_sections.json` (arcadie-cracan/QuickUVM#139) refreshes such
// a body itself. For the ones before it the host runs `checkSections`
// (`src/sections-check.ts`) after each generation; this leg runs that very
// function with the real generator — relative `-o tb` in place, an absolute
// temporary folder for the fresh run, as the host does — and holds:
//   - what is kept, and that exactly that is named a FACT;
//   - that the user's code is never named, and is put to the user only when
//     what is generated under it has changed;
//   - that a bench changed out of the extension's sight is asked about;
//   - that after a refusal the bodies quick-uvm generated itself are named;
//   - that the advice (empty the section, generate again) gives the bench a
//     fresh folder gets.
{
  const build = async (entry, name) => {
    await esbuild.build({
      entryPoints: [entry],
      outfile: join(outDir, name),
      bundle: true,
      format: "esm",
      platform: "node",
      logLevel: "silent",
    });
    return import(pathToFileURL(join(outDir, name)));
  };
  const sec = await build("src/sections.ts", "sections.mjs");
  const chk = await build("src/sections-check.ts", "sections-check.mjs");
  const dut = { module: "cbox", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false };
  const agent = (text, n, w) =>
    ops.createAgent(text, { name: n, inputs: [{ name: `${n}x`, width: w }], outputs: [{ name: `${n}y`, width: w }] });
  const one = agent(ops.setDut(ops.newConfigText("cbox"), dut), "a", 4);
  const two = agent(one, "b", 12);
  const three = agent(two, "c", 3);
  const four = agent(three, "d", 5);

  /** one workspace: the configuration, `tb` beside it, and what the host keeps */
  const workspace = () => {
    const ws = mkdtempSync(join(tmpdir(), "quickuvm-e2e-sections-"));
    const cfg = join(ws, "b.quickuvm.yaml");
    const tb = join(ws, "tb");
    const host = { memory: undefined, writesRecord: undefined };
    const run = (out) => {
      const r = quickUvm(["generate", "-c", cfg, "-o", out], ws);
      return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
    };
    return {
      ws,
      tb,
      host,
      /** `quick-uvm generate` in place, as the host runs it (a relative -o) */
      generate(text) {
        writeFileSync(cfg, text);
        return run("tb");
      },
      /** the host's check after a generation */
      async check(opts) {
        const r = await chk.checkSections({
          outAbs: tb,
          memory: host.memory,
          writesRecord: host.writesRecord,
          generateFresh: async (dir) => {
            const f = run(dir);
            return { ok: f.status === 0, detail: f.out.slice(-300) };
          },
          ...opts,
        });
        host.memory = r.memory;
        if (r.writesRecord !== undefined) {
          host.writesRecord = r.writesRecord;
        }
        return r;
      },
      /** a fresh generation of the configuration on disk, kept for comparing */
      fresh(name) {
        const r = run(join(ws, name));
        assert.equal(r.status, 0, r.out.slice(-600));
        return join(ws, name);
      },
      read: (file) => readFileSync(join(tb, file), "utf8").replace(/\r\n/g, "\n"),
      body: (file, section) => sec.sectionBodies(readFileSync(join(tb, file), "utf8")).get(section),
      setBody(file, section, body) {
        const p = join(tb, file);
        const text = readFileSync(p, "utf8");
        const re = new RegExp(`(pragma quickuvm custom ${section} begin\\r?\\n)[\\s\\S]*?([ \\t]*(?://|#) pragma quickuvm custom ${section} end)`);
        assert.match(text, re, `no section ${section} in ${file}`);
        writeFileSync(p, text.replace(re, (_m, begin, end) => `${begin}${body}${end}`));
      },
    };
  };
  const names = (refs) => refs.map((r) => `${r.file}:${r.section}`).sort();
  const rels = (dir) => listFiles(dir).map((p) => p.slice(dir.length + 1).replace(/\\/g, "/"));
  const lf = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
  /** the files of `tb` that are not what the fresh folder has */
  const unlike = (w, fresh) =>
    rels(fresh).filter((f) => f !== sec.SECTIONS_RECORD && lf(join(fresh, f)) !== lf(join(w.tb, f))).sort();
  const PREDICTOR = "cbox_reference_model.svh:prediction_logic";
  const INSTANCE = "tb_top.sv:dut_connections";
  const STUB = "cbox.sv:dut_logic";

  // 1. one agent into an empty folder; the user writes the predictor and a hook
  const w = workspace();
  assert.equal(w.generate(one).status, 0);
  const first = await w.check({ existed: false });
  w.setBody("cbox_reference_model.svh", "prediction_logic", "  extr.ay = extr.ax;\n");
  w.setBody("a_driver.svh", "initialize_additional", "    // my reset values\n");

  // 2. a second agent, generated over the bench
  assert.equal(w.generate(two).status, 0);
  const second = await w.check({ existed: true });
  if (first.kind === "stood-down") {
    // the fixed generator: it keeps its own record, and nothing is left behind
    assert.equal(second.kind, "stood-down", "a generator that wrote its record into an empty folder should stand the check down");
    assert.equal(w.host.writesRecord, true);
    assert.ok(existsSync(join(w.tb, sec.SECTIONS_RECORD)));
    assert.match(w.read("tb_top.sv"), /\.bx\(/, "the fixed generator should connect the new agent itself");
    assert.deepEqual(unlike(w, w.fresh("fresh")), ["a_driver.svh", "cbox_reference_model.svh"],
      "apart from the user's two files the bench should be the one a fresh folder gets");
    console.log(`  ok    this quick-uvm keeps ${sec.SECTIONS_RECORD} and refreshes an untouched generated body itself (QuickUVM#139): after a second agent tb_top connects it and only the user's two files differ from a fresh generation — checkSections stands down`);
  } else {
    assert.equal(first.kind, "judged");
    assert.deepEqual([first.stale, first.review], [[], []]);
    assert.equal(w.host.writesRecord, false);
    assert.doesNotMatch(w.read("tb_top.sv"), /\.bx\(/,
      `a second agent is now connected in place, and no ${sec.SECTIONS_RECORD} was written — how does this generator refresh it?`);
    // exactly the bodies left behind are named; what the user wrote is not
    assert.deepEqual(names(second.stale), [STUB, INSTANCE]);
    assert.ok(names(second.review).every((n) => n === PREDICTOR), names(second.review).join(" "));
    // the same bench, nothing remembered (another machine): asked, never stated
    const blind = await chk.checkSections({
      outAbs: w.tb, existed: true, memory: undefined, writesRecord: false,
      generateFresh: async (dir) => ({ ok: quickUvm(["generate", "-c", join(w.ws, "b.quickuvm.yaml"), "-o", dir], w.ws).status === 0 }),
    });
    assert.deepEqual(blind.stale, []);
    assert.deepEqual(names(blind.review), [PREDICTOR, STUB, INSTANCE].sort());

    // 3. the advice: empty each such section, generate again
    for (const s of second.stale) {
      w.setBody(s.file, s.section, "");
    }
    assert.equal(w.generate(two).status, 0);
    const third = await w.check({ existed: true });
    assert.deepEqual([third.stale, third.review], [[], []]);
    assert.match(w.read("tb_top.sv"), /\.bx\(/);
    assert.deepEqual(unlike(w, w.fresh("fresh2")), ["a_driver.svh", "cbox_reference_model.svh"],
      "apart from the user's two files the bench should be the one a fresh folder gets");
    console.log(`  ok    a second agent, generated over the first bench: quick-uvm keeps ${names(second.stale).join(", ")} as generated for ONE agent (exit 0, no ${sec.SECTIONS_RECORD}) — checkSections names exactly those as left behind, not the user's predictor or hook; emptied and generated again, tb_top connects the agent and, the user's two files apart, the bench is the one a fresh folder gets`);

    // 4. a body the user TOUCHED: one comment line in the DUT instance, then a
    // third agent. It is not "the user's, nothing to say" — the instance lacks
    // the new ports. Put to the user once; the untouched stub stays a fact.
    w.setBody("tb_top.sv", "dut_connections", `${w.body("tb_top.sv", "dut_connections").replace(/[ \t]*$/, "")}  // my note\n`);
    assert.equal(w.generate(two).status, 0);
    assert.deepEqual(names((await w.check({ existed: true })).review), [], "an edit under which nothing changed is the user's");
    assert.equal(w.generate(three).status, 0);
    const touched = await w.check({ existed: true });
    assert.doesNotMatch(w.read("tb_top.sv"), /\.cx\(/);
    assert.deepEqual(names(touched.stale), [STUB]);
    assert.ok(names(touched.review).includes(INSTANCE), names(touched.review).join(" "));
    assert.equal(w.generate(three).status, 0);
    const again = await w.check({ existed: true });
    assert.deepEqual([names(again.stale), names(again.review)], [[STUB], []], "asked once per generated content");
    console.log(`  ok    one comment line typed into ${INSTANCE}, then a third agent: quick-uvm keeps the instance without the new ports — checkSections puts it to the user (once; not again at the next generation) and still names the untouched ${STUB} as left behind`);

    // 5. out of sight: the bench is brought in step by a generation the host
    // does not see (a terminal), then a fourth agent is generated from the
    // extension. What is remembered describes an older bench: asked, not silent.
    w.setBody("tb_top.sv", "dut_connections", "");
    w.setBody("cbox.sv", "dut_logic", "");
    assert.equal(w.generate(three).status, 0);
    assert.match(w.read("tb_top.sv"), /\.cx\(/);
    assert.equal(w.generate(four).status, 0);
    const unseen = await w.check({ existed: true });
    assert.doesNotMatch(w.read("tb_top.sv"), /\.dx\(/);
    assert.deepEqual(names(unseen.stale), []);
    for (const n of [STUB, INSTANCE]) {
      assert.ok(names(unseen.review).includes(n), `${n} changed out of sight and is not what the configuration generates: ${names(unseen.review).join(" ")}`);
    }
    console.log(`  ok    a bench regenerated out of the extension's sight (three agents, from a terminal), then a fourth agent: the kept ${INSTANCE} and ${STUB} are not what was remembered — checkSections asks about them instead of taking them for the user's edits`);

    // 6. a REFUSAL. A second clock domain changes which sections tb_top has:
    // quick-uvm calls the generated reset generator "hand edits" with no home.
    // The host knows it is not: after each refusal it names the bodies
    // quick-uvm generated itself; emptied, the generation goes through.
    const r = workspace();
    assert.equal(r.generate(two).status, 0);
    await r.check({ existed: false });
    const clocks = ops.addClockDomain(two, "clk2");
    let run = r.generate(clocks);
    if (run.status === 0) {
      console.log("  ok    quick-uvm now GENERATES a second clock domain over an existing single-clock bench (changed upstream) — the refusal path of checkSections is no longer reached this way");
    } else {
      const told = [];
      for (let round = 0; run.status !== 0; round++) {
        assert.ok(round < 4, `still refused after emptying what was named:\n${run.out.slice(-600)}`);
        assert.ok(sec.refusalAboutSections(run.out), `refused for a reason that is not about a marked section:\n${run.out.slice(-600)}`);
        const refused = await r.check({ existed: true, refused: true });
        assert.equal(refused.kind, "judged", refused.why);
        assert.ok(refused.stale.length > 0, `refused, and no body the generator wrote itself is named:\n${run.out.slice(-600)}`);
        assert.deepEqual(refused.review, []);
        told.push(names(refused.stale).join(", "));
        for (const s of refused.stale) {
          r.setBody(s.file, s.section, "");
        }
        run = r.generate(clocks);
      }
      assert.match(told[0], /tb_top\.sv:reset_generator/, "the section quick-uvm said had no home should be among the first named");
      const after = await r.check({ existed: true });
      assert.deepEqual([after.stale, after.review], [[], []]);
      assert.deepEqual(unlike(r, r.fresh("fresh")), [], "after the refusals the bench should be the one a fresh folder gets");
      console.log(`  ok    a second clock domain over an untouched bench is REFUSED by quick-uvm ("hand edits ... no home", exit 1): checkSections names what quick-uvm generated itself (${told.join(" | then ")}); emptied, it generates, and the bench is the one a fresh folder gets`);
    }
  }
}

// --- scenario 21 (Nov 2026): "CREATE SUBENV" ON A BENCH THAT IS MORE THAN A SHELL.
// The composition scenarios above start from an empty top. The gesture is also
// offered on an ordinary bench — a clocked DUT, agents, a scoreboard, coverage —
// and there quick-uvm 1.3.0 has two kinds of answer, both probed:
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
    (t) => ops.setScoreboardField(ops.setScoreboardField(twoStream(t), "sb1", "match", "out_of_order"), "sb1", "match_key", "x"),
    /scoreboard "sb1" with match: out_of_order/, CUSTOM); // (on a composition the first of the two edits is refused)
  wall("a scoreboard with max_latency", (t) => ops.setScoreboardField(twoStream(t), "sb1", "max_latency", 4),
    /scoreboard "sb1" with max_latency/, CUSTOM);
  wall("a probe", (t) => ops.addProbe(t, { name: "pr", path: "u.x", width: 4 }),
    /the probe "pr"/, /`probes` are not yet supported on a subsystem bench/);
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
  wall("a replicated agent", (t) => ops.setAgentField(t, "cmd", "replicas", 2),
    /the replicated agent "cmd"/, /replicas/, false,
    (t) => byHand(t, "    interface: cmd_if\n", "    interface: cmd_if\n    replicas: 2\n"));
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

  // (3) what a composition LEAVES OUT (the adversarial review of the first cut,
  //     which listed virtual sequences as "accepted … each generates"). The
  //     generator does not refuse these: it exits 0 and the thing is not there.
  //     A composition's test always runs the generated top sequence — every
  //     default sequence in a fork/join. Each leg: the mutations refuse it from
  //     both sides; on the BENCH the thing is generated (the control — the
  //     check can see it); on the composition, written around the walls, it is
  //     not. A generator that renders one prints another line.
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
  //     FROM quick-uvm 1.4.0 (QuickUVM#144) the generator renders them, and the
  //     rules follow its version (`generatorAtLeast`, said at the top of this
  //     script): the walls are down, so the legs turn round — the mutations must
  //     WRITE each thing, composing a bench that has it and adding it to a
  //     composition, and the generator must render what they wrote.
  const FIXED = ops.generatorAtLeast(1, 4);
  const rendered = [];
  const left = (label, add, mutRe, isLeftOut, pre) => {
    const plain = askDir(add(bench), {}, pre);
    assert.equal(plain.status, 0, `${label}: the ordinary bench does not generate:\n${plain.out.slice(-600)}`);
    assert.equal(isLeftOut(plain.tb), false, `${label}: the check does not see it on an ordinary bench — it proves nothing`);
    if (FIXED) {
      for (const [how, text] of [
        ["a bench that has it, composed", wire(ops.createSubenvs(add(bench), subs))],
        ["added to a composition", add(composed)],
      ]) {
        const g = askDir(text, blocks, pre);
        assert.equal(g.status, 0, `${label} (${how}): quick-uvm ${GEN} refuses what the mutation wrote:\n${g.out.slice(-600)}`);
        assert.equal(isLeftOut(g.tb), false,
          `${label} (${how}): quick-uvm ${GEN} generated the bench WITHOUT it — the wall is needed on this version too (compositionTopFixed, src/quickuvm.ts)`);
      }
      return;
    }
    assert.throws(() => ops.createSubenvs(add(bench), subs), mutRe, `${label}: the mutation should refuse to compose it`);
    assert.throws(() => add(composed), mutRe, `${label}: added to a composition, the mutation should refuse it`);
    const r = askDir(aroundComposition(composed, add), blocks, pre);
    assert.equal(r.status, 0,
      `${label}: quick-uvm REFUSES it on a composition now — it belongs with the refused kinds, not in IGNORED_ON_COMPOSITION (src/quickuvm.ts):\n${r.out.slice(-600)}`);
    if (!isLeftOut(r.tb)) {
      rendered.push(label);
    }
  };
  const SAID = /QuickUVM leaves out, without a word/;
  left("a virtual sequence",
    (t) => ops.setTestField(
      ops.addVirtualSequence(t, { name: "both_vseq", mode: "parallel", steps: [{ agent: "cmd", sequence: "cmd_seq" }, { agent: "rsp", sequence: "rsp_seq" }] }),
      "sys_top_test", "vseq", "both_vseq"),
    SAID,
    (tb) => tbFile(tb, "both_vseq.svh") === null && !(tbFile(tb, "sys_top_test.svh") ?? "").includes("both_vseq"));
  left("a test's own sequence",
    (t) => ops.setTestSequence(ops.addAgentSequence(t, "cmd", { name: "cmd_burst", kind: "random", count: 4 }), "sys_top_test", { agent: "cmd", name: "cmd_burst" }),
    /the sequence chosen for test "sys_top_test"/,
    (tb) => !(tbFile(tb, "sys_top_test.svh") ?? "").includes("cmd_burst"));
  left("auto_virtual_sequences: false",
    (t) => ops.setBenchField(t, "auto_virtual_sequences", false),
    /`auto_virtual_sequences: false`/,
    // off: the test starts an agent's sequence itself; left out: it starts the top sequence
    (tb) => /_vseq::type_id::create/.test(tbFile(tb, "sys_top_test.svh") ?? ""));
  left("auto_vseq_mode: sequential",
    (t) => ops.setBenchField(t, "auto_vseq_mode", "sequential"),
    /`auto_vseq_mode: sequential`/,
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
    left("a VIP agent",
      (t) => ops.addVipAgent(t, "io", `vip/gen/${basename(manifest)}`),
      /the VIP agent "io"/,
      (tb) => tbFile(tb, "io_driver.svh") !== null,
      (d) => cpSync(vipDir, join(d, "vip"), { recursive: true }));
  }
  console.log(
    FIXED
      ? `  ok    create subenv: on quick-uvm ${GEN} a composition's top takes a virtual sequence, a test's own sequence, the two automatic-sequence settings and a VIP reference — the mutations write each (composing a bench that has it, and adding it to a composition) and the generator renders what they wrote`
      : rendered.length === 0
      ? "  ok    create subenv: what a composition leaves out without a word — a virtual sequence, a test's own sequence, the two automatic-sequence settings, a VIP reference — is generated on the bench, is NOT on the composition (exit 0), and is refused by the mutations from both sides"
      : `  ok    create subenv: quick-uvm now RENDERS on a composition: ${rendered.join("; ")} (changed upstream) — those kinds of IGNORED_ON_COMPOSITION may go; the mutation still refuses them`
  );

  // (3b) quick-uvm >= 1.4.0 generates those things — and REFUSES four shapes they
  //      can take (the review of the version limit found the gestures walking
  //      into each once the walls were down). Each: Architect refuses or reports
  //      it, and the generator refuses it too. A generator that takes one prints
  //      another line: that wall may go.
  if (FIXED) {
    const taken = [];
    const asked = (label, text, genRe, files = blocks, pre) => {
      const r = askDir(text, files, pre);
      if (r.status === 0) {
        taken.push(label);
        return;
      }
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
    // a VIP whose interface takes a reset (generated by this quick-uvm, so its
    // manifest says so): the host refuses it (`vipAgentReset`)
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
    assert.equal(ops.vipAgentReset(readFileSync(rman, "utf8"), "io", iface), "rst_n");
    asked("a VIP whose interface takes a reset", ops.addVipAgent(composed, "io", `vip/gen/${basename(rman)}`),
      /takes a reset/, blocks, (d) => cpSync(rvipDir, join(d, "vip"), { recursive: true }));
    console.log(
      taken.length === 0
        ? `  ok    create subenv: on quick-uvm ${GEN} the walls that are left — tests with nothing to start, a virtual sequence named like another generated file, the top's clock unit, a VIP that takes a reset — are each refused or reported by Architect and refused by the generator`
        : `  ok    create subenv: quick-uvm ${GEN} now GENERATES: ${taken.join("; ")} (changed upstream) — that wall of Architect's may go`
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

  // (5) THE BOUNDARY AGENTS' CLOCK (review; compiled and simulated on Xcelium
  //     25.09: `*W,CSINFI implicit wire has no fanin (tb_top.clk)`, the net
  //     stays z, the test has not ended after 5 ms). The blocks above are
  //     combinational, and the top then declares the shared `clk`. With every
  //     block CLOCKED — what the skeletons of "Create subenv" are over
  //     sequential RTL — each block has its own `<block>_clk`, and the boundary
  //     agents' interfaces sit on a `clk` nobody declares: exit 0. No simulator
  //     here: the generated top is read. `boundaryClockUndriven` reports it.
  const clockedBlock = (name, agent, active) =>
    `${blockOf(name, agent, active).replace('reset: "", combinational: true', "reset: rst_n")}reset: {external: true}\n`;
  const clockedBlocks = {
    "producer.quickuvm.yaml": clockedBlock("producer", "prod_agent", true),
    "consumer.quickuvm.yaml": clockedBlock("consumer", "cons_agent", false),
  };
  const parsed = (files) => ({ p1: ops.parseQuvm(files["producer.quickuvm.yaml"]), c1: ops.parseQuvm(files["consumer.quickuvm.yaml"]) });
  assert.equal(parsed(clockedBlocks).p1.dut.combinational, undefined, "the clocked block fixture is not clocked");
  const onBoundary = (tb) => /^\s*cmd_if\s+cmd_if_inst\s*\(\s*clk\s*\)/m.test(tbFile(tb, "tb_top.sv") ?? "");
  const declared = (tb) => /^\s*(logic|wire|bit|reg)\s+clk\s*;/m.test(tbFile(tb, "tb_top.sv") ?? "");
  // the control: with combinational blocks the net is declared, and nothing is reported
  const shared = askDir(composed, blocks);
  assert.equal(shared.status, 0);
  assert.ok(onBoundary(shared.tb) && declared(shared.tb), "combinational blocks: the top no longer puts the boundary agents on a declared `clk` — re-read the template");
  assert.equal(ops.boundaryClockUndriven(ops.parseQuvm(composed), parsed(blocks)), null);
  const lone = askDir(composed, clockedBlocks);
  assert.equal(lone.status, 0, `a composition over clocked blocks no longer generates:\n${lone.out.slice(-600)}`);
  if (FIXED) {
    // quick-uvm >= 1.4.0: the net is declared, and the finding is silent — a
    // false error otherwise. Both halves are asked: the rule and the generator.
    assert.equal(ops.boundaryClockUndriven(ops.parseQuvm(composed), parsed(clockedBlocks)), null);
    assert.ok(onBoundary(lone.tb) && declared(lone.tb),
      `quick-uvm ${GEN} does not declare the boundary agents' clk over clocked blocks — boundary-clock-undriven must report this version too`);
    console.log(`  ok    create subenv: on quick-uvm ${GEN} the boundary agents' interfaces are on a clk the generated top declares, over clocked blocks too — and the boundary-clock-undriven finding is silent`);
  } else {
    // before the fix: the rule reports it, and the generated top shows why
    assert.deepEqual(ops.boundaryClockUndriven(ops.parseQuvm(composed), parsed(clockedBlocks)), { agents: ["cmd", "rsp"], blocks: ["p1", "c1"] });
    if (onBoundary(lone.tb) && !declared(lone.tb)) {
      console.log("  ok    create subenv: over blocks that are all clocked the boundary agents' interfaces are on a `clk` the generated top does not declare (exit 0) — the boundary-clock-undriven finding reports it; with a combinational block the net is declared");
    } else {
      console.log("  ok    create subenv: quick-uvm now gives the boundary agents a declared clock over clocked blocks (fixed upstream) — limit the boundary-clock-undriven finding to the generators before the fix");
    }
  }
}

// --- scenario 23 (Nov 2026): REPLICAS WHERE THE ENV IS PACKAGED (QuickUVM#125).
// A replicated agent gets per-replica scoreboards (`<dut>_<agent>_<i>_*`), which
// only the FLAT env threads. On a `layout: packaged` bench quick-uvm 1.3.0 exits
// 0 with an env package that includes the single scoreboard's files it never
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
  const plain = ops.createAgent(clocked("buf"), { name: "cmd", inputs: [{ name: "d", width: 8 }], outputs: [{ name: "q", width: 8 }] });
  const flat = ops.setAgentField(plain, "cmd", "replicas", 2);
  // the walls, both ways in
  assert.throws(() => ops.setBenchField(flat, "layout", "packaged"), /needs the flat layout/);
  assert.throws(() => ops.setAgentField(ops.setBenchField(plain, "layout", "packaged"), "cmd", "replicas", 2), /needs the flat layout/);
  // the shape, written around them (by hand), and what the extension says of it
  const packaged = `layout: packaged\n${flat}`;
  assert.deepEqual(ops.replicasWherePackaged(ops.parseQuvm(packaged)), ["cmd"]);
  const control = tryGen({ "buf.quickuvm.yaml": flat }, "buf.quickuvm.yaml");
  assert.equal(control.status, 0, `the flat replicated bench no longer generates:\n${control.out.slice(-600)}`);
  const pkg = tryGen({ "buf.quickuvm.yaml": packaged }, "buf.quickuvm.yaml");
  // a block composed under a parent, next to an ordinary one
  const blk = ops.createAgent(clocked("blk"), { name: "blk_a", inputs: [{ name: "d", width: 8 }], outputs: [{ name: "q", width: 8 }] });
  const top = ops.createSubenvs(
    ops.setDut(ops.newConfigText("sys"), { module: "sys", clock: "clk", reset: null, resetActiveLow: false, combinational: true }),
    [
      { name: "u_buf", config: "buf.quickuvm.yaml", params: {} },
      { name: "u_blk", config: "blk.quickuvm.yaml", params: {} },
    ]
  );
  const composedControl = tryGen({ "sys.quickuvm.yaml": top, "buf.quickuvm.yaml": plain, "blk.quickuvm.yaml": blk }, "sys.quickuvm.yaml");
  assert.equal(composedControl.status, 0, `the composition of two plain blocks no longer generates:\n${composedControl.out.slice(-600)}`);
  const composed = tryGen({ "sys.quickuvm.yaml": top, "buf.quickuvm.yaml": flat, "blk.quickuvm.yaml": blk }, "sys.quickuvm.yaml");
  if (ops.generatorAtLeast(1, 4)) {
    assert.notEqual(pkg.status, 0, `quick-uvm ${GEN} generates replicas on a packaged bench — read the env package before lifting the wall`);
    assert.match(pkg.out, /`replicas` \(agent 'cmd'\) is supported on the default `layout: flat` only/);
    assert.notEqual(composed.status, 0, `quick-uvm ${GEN} composes a replicated block — read the subsystem top before lifting the finding`);
    assert.match(composed.out, /block 'buf' uses agent `replicas`\/`instances`, which a composition does not carry/);
    console.log(`  ok    replicas: on quick-uvm ${GEN} a packaged bench and a composed block with a replicated agent are refused — the mutations refuse the first, the replicas-packaged finding reports both`);
  } else {
    // before 1.4.0: exit 0, and the env package names files nobody wrote
    assert.equal(pkg.status, 0, `quick-uvm ${GEN}: the packaged replicated bench is refused now:\n${pkg.out.slice(-600)}`);
    const envPkg = readFileSync(join(pkg.tb, "buf_env_pkg.sv"), "utf8");
    const missing = [...envPkg.matchAll(/`include\s+"([^"]+)"/g)]
      .map((m) => m[1])
      .filter((f) => f !== "uvm_macros.svh" && !existsSync(join(pkg.tb, f)));
    assert.ok(missing.length > 0, `quick-uvm ${GEN}: the packaged env package includes only files it wrote — re-read the rule`);
    console.log(`  ok    replicas: on quick-uvm ${GEN} a packaged replicated bench generates (exit ${pkg.status}) an env package that includes ${missing.join(", ")}, never written; a composed replicated block exits ${composed.status} — the mutations and the replicas-packaged finding stand on every generator`);
  }
}

console.log("the end-to-end flow (yamlops -> quick-uvm generate) is green");
