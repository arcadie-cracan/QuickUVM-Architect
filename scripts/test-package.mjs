// What `npm run package` puts in the .vsix: exactly the files the extension runs
// with. The list in package.json is a closed one ("files"): with a list of
// exclusions, everything a working folder holds and git does not (notes, benches,
// a clone) would have been published.
//   npm run test:package
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

const pkg = JSON.parse(readFileSync("package.json", "utf8"));

test("the package is a closed list, and every entry of it exists", () => {
  assert.ok(!existsSync(".vscodeignore"), "vsce refuses both");
  for (const entry of pkg.files) {
    assert.doesNotMatch(entry, /\*\*|^\*|^\.|\/$/, `${entry}: too wide`);
    if (entry.startsWith("dist/")) {
      continue; // built by vscode:prepublish
    }
    const [dir, name] = entry.includes("/") ? entry.split("/") : [".", entry];
    const re = new RegExp(`^${name.replace(/[.]/g, "\\.").replace(/\*/g, ".*")}$`);
    assert.ok(readdirSync(dir).some((f) => re.test(f)), `${entry}: matches nothing`);
  }
});

test("what the code opens at run time is in the list", () => {
  const listed = (f) =>
    pkg.files.some((e) =>
      new RegExp(`^${e.replace(/[.]/g, "\\.").replace(/\*/g, "[^/]*")}$`).test(f)
    );
  const need = ["backend/svmodel.py", "dist/extension.js", "dist/webview.js", "dist/properties.js",
    "media/webview.css", "media/icon.svg", pkg.icon, "l10n/bundle.l10n.ro.json",
    "package.nls.json", "package.nls.ro.json", "LICENSE", "THIRD-PARTY-NOTICES.txt"];
  for (const m of JSON.stringify(pkg.contributes).matchAll(/"(?:\.\/)?(media\/[^"]+)"/g)) {
    need.push(m[1]);
  }
  for (const f of need) {
    assert.ok(listed(f), f);
  }
});

test("the icon is a square PNG of at least 128 px", () => {
  const b = readFileSync(pkg.icon);
  assert.equal(b.toString("latin1", 1, 4), "PNG");
  const [w, h] = [b.readUInt32BE(16), b.readUInt32BE(20)];
  assert.ok(w === h && w >= 128, `${w}x${h}`);
});

test("the changelog has the version, and the licences of the bundled code are there", () => {
  assert.match(readFileSync("CHANGELOG.md", "utf8"), new RegExp(`^## ${pkg.version.replace(/\./g, "\\.")}\\b`, "m"));
  const notices = readFileSync("THIRD-PARTY-NOTICES.txt", "utf8");
  for (const name of ["elkjs", "yaml"]) {
    const v = JSON.parse(readFileSync(`node_modules/${name}/package.json`, "utf8")).version;
    assert.ok(notices.includes(`${name} ${v}`), `${name} ${v}`);
  }
});

console.log(`\n${passed} package tests passed.`);
