// Node tests for the Python packages the extension asks for (src/requirements.ts):
//   npm run test:requirements
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outFile = join(mkdtempSync(join(tmpdir(), "quickuvm-requirements-")), "r.mjs");
await esbuild.build({
  stdin: {
    contents: 'export * from "./src/requirements"; export { MIN_GENERATOR } from "./src/quickuvm";',
    resolveDir: ".",
    loader: "ts",
  },
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { INSTALL_GENERATOR, MIN_GENERATOR, PIP_SPEC, missingTool, pipCommand } = await import(pathToFileURL(outFile));

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

test("a missing package is told from any other failure", () => {
  const trace = (mod) =>
    'Traceback (most recent call last):\r\n  File "svmodel.py", line 21, in <module>\r\n' +
    `ModuleNotFoundError: No module named '${mod}'\r\n`;
  assert.equal(missingTool(trace("pyslang")), "pyslang");
  assert.equal(missingTool(trace("pyslang.driver")), "pyslang", "too old to have it");
  assert.equal(missingTool(trace("quick_uvm")), "quick-uvm");
  assert.equal(missingTool(trace("jinja2")), null);
  assert.equal(missingTool(trace("pyslang_extra")), null);
  assert.equal(missingTool("a.sv:1:2: error: No module named 'pyslang'"), null);
  assert.equal(missingTool(""), null);
});

test("the versions are the ones the repository is tested with", () => {
  assert.equal(PIP_SPEC.pyslang, readFileSync("backend/requirements.txt", "utf8").trim());
  assert.ok(PIP_SPEC["quick-uvm"].endsWith(`/v${INSTALL_GENERATOR}.zip`));
});

test("the quick-uvm that is installed is one the extension accepts, and the README says the same", () => {
  const n = (v) => v.split(".").map(Number);
  const [a, b] = [n(INSTALL_GENERATOR), n(MIN_GENERATOR)];
  assert.ok(a.length === 3 && a.every(Number.isInteger), "a release, not a pre-release");
  assert.ok((a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) >= 0, `${INSTALL_GENERATOR} < ${MIN_GENERATOR}`);
  const readme = readFileSync("README.md", "utf8");
  assert.deepEqual(readme.match(/https:\S+QuickUVM\/archive\/[^"\s]+/g), [PIP_SPEC["quick-uvm"]]);
  assert.ok(readme.includes(`**${MIN_GENERATOR} or newer**`));
});

test("the command as shown: a Python path with spaces is quoted", () => {
  assert.equal(pipCommand("pyslang", "python"), `python -m pip install "${PIP_SPEC.pyslang}"`);
  assert.match(pipCommand("pyslang", "C:/My Tools/python.exe"), /^"C:\/My Tools\/python.exe" -m/);
});

test("no text of the extension or of the documents installs quick-uvm by its bare name", () => {
  // it is not on PyPI: whoever registered the name there would be installed
  const files = ["README.md", "CONTRIBUTING.md", "l10n/bundle.l10n.ro.json"];
  for (const dir of ["src", "docs"]) {
    for (const f of readdirSync(dir, { recursive: true }).map(String)) {
      if (/\.(ts|md)$/.test(f)) {
        files.push(join(dir, f));
      }
    }
  }
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    assert.doesNotMatch(text, /pip install (-U |--upgrade )?["']?quick-uvm/, f);
    assert.doesNotMatch(text, /pip install ["']?pyslang["']?(\s|`|\)|$)/m, `${f}: which pyslang?`);
  }
});

console.log(`\n${passed} requirements tests passed.`);
