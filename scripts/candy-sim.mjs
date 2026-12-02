// The benches of the "Candy Lovers" tutorial series, READY TO SIMULATE.
//
//   npm run sim:candy -- <outdir>
//
// The extension has no simulator, and neither has this script: it prepares, for
// each bench of the series, a folder a simulator can run as it is —
//
//   <outdir>/<bench>/tb/            the testbench `quick-uvm generate` writes for
//                                   the configuration the tutorial's gestures
//                                   produce (scripts/candy-benches.mjs), with
//                                   - the real RTL in place of the generated stub,
//                                   - each marked section filled with the code
//                                     the tutorial SHOWS for it (the fenced blocks
//                                     tagged `<!-- seam: <file>:<section> -->`);
//   <outdir>/<bench>/*.sv           what is compiled before the bench (the
//                                   hand-written register model of part 3);
//   <outdir>/<bench>/tb/simulate.sh the Xcelium command of every test.
//
// So what is simulated is what a reader who follows the documents ends up with,
// built mechanically from them. The results recorded in
// docs/tutorial-candy-lovers.md come from running these folders.
// Needs quick-uvm (as `npm run test:e2e` does). Files are written with LF.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const out = process.argv[2];
if (!out) {
  console.error("usage: npm run sim:candy -- <outdir>");
  process.exit(2);
}
const ROOT = process.cwd();
const tmp = mkdtempSync(join(tmpdir(), "quickuvm-candy-sim-"));
const fwd = (p) => p.replace(/\\/g, "/");
writeFileSync(
  join(tmp, "entry.ts"),
  [
    `export * as ops from ${JSON.stringify(fwd(join(ROOT, "src/yamlops.ts")))};`,
    `export * as R from ${JSON.stringify(fwd(join(ROOT, "src/resolved.ts")))};`,
  ].join("\n")
);
await esbuild.build({
  entryPoints: [join(tmp, "entry.ts")],
  outfile: join(tmp, "pure.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
const { ops, R } = await import(pathToFileURL(join(tmp, "pure.mjs")));
const candy = await import(pathToFileURL(join(ROOT, "scripts", "candy-benches.mjs")));

const env = { ...process.env, PYTHONUTF8: "1" };
function quickUvm(args, cwd) {
  let r = spawnSync("quick-uvm", args, { cwd, env, encoding: "utf8" });
  if (r.error?.code === "ENOENT") {
    r = spawnSync("python", ["-c", "from quick_uvm.cli import main; main()", ...args], {
      cwd,
      env,
      encoding: "utf8",
    });
  }
  return r;
}
// the benches are folded by the extension's rules, which are those of its
// minimum quick-uvm (`MIN_GENERATOR`): an older generator would build them otherwise
const GEN = ops.parseGeneratorVersion(quickUvm(["--version"], tmp).stdout ?? "");
ops.setGeneratorVersion(GEN);
if (!GEN || ops.generatorBelowMinimum()) {
  console.error(`sim:candy: quick-uvm ${GEN ?? "of an unreadable version"} is installed — ${ops.MIN_GENERATOR} or newer is needed`);
  process.exit(1);
}
let asked = 0;
const keepOf = (text, gesture) => {
  const d = join(tmp, `resolve${asked++}`);
  mkdirSync(d);
  writeFileSync(join(d, "b.quickuvm.yaml"), text);
  const r = quickUvm(["resolve", "-c", join(d, "b.quickuvm.yaml")], d);
  if (r.status !== 0) {
    throw new Error(`quick-uvm resolve failed:\n${r.stdout}${r.stderr}`);
  }
  return R.keepOnFirstAnalysis(
    R.parseResolved(r.stdout),
    ops.parseQuvm(text).agents.map((a) => a.name),
    gesture
  );
};

const stages = {
  taster: candy.tasterStages(ops, keepOf),
  subsystem: candy.subsystemStages(ops, keepOf),
  registers: candy.registersStages(ops, keepOf),
};
const used = new Map(); // doc -> the seams some bench applied
for (const bench of candy.SIM_BENCHES) {
  const gen = join(tmp, bench.name);
  mkdirSync(gen);
  const cfg = join(gen, `${bench.name}.quickuvm.yaml`);
  writeFileSync(cfg, stages[bench.stages][bench.stage]);
  const r = quickUvm(["generate", "-c", cfg, "-o", join(gen, "tb")], gen);
  if (r.status !== 0) {
    throw new Error(`quick-uvm generate failed for ${bench.name}:\n${r.stdout}${r.stderr}`);
  }
  const generated = Object.fromEntries(
    readdirSync(join(gen, "tb"), { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => [e.name, readFileSync(join(gen, "tb", e.name), "utf8")])
  );
  const seams = candy.taggedSeams(readFileSync(join(ROOT, bench.doc), "utf8"));
  const { files, applied } = candy.readyToSimulate(bench, generated, seams, (p) =>
    readFileSync(join(ROOT, p), "utf8")
  );
  const dir = resolve(out, bench.name);
  rmSync(dir, { recursive: true, force: true });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  writeFileSync(join(dir, `${bench.name}.quickuvm.yaml`), stages[bench.stages][bench.stage].replace(/\r\n/g, "\n"));
  const set = used.get(bench.doc) ?? new Set();
  applied.forEach((a) => set.add(a));
  used.set(bench.doc, set);
  console.log(`  ok    ${bench.name}: ${Object.keys(files).length} files, sections filled: ${applied.join(", ") || "none"}`);
  console.log(`        tests: ${bench.tests.join(", ")}`);
}
// a fragment no bench took names a file or a section the generator does not write
for (const [doc, set] of used) {
  for (const s of candy.taggedSeams(readFileSync(join(ROOT, doc), "utf8"))) {
    if (!set.has(`${s.file}:${s.section}`)) {
      throw new Error(`${doc}: the code shown for ${s.file}:${s.section} fits no generated bench`);
    }
  }
}
console.log(`\nready in ${resolve(out)} — in each <bench>/tb: bash simulate.sh (Xcelium)`);
