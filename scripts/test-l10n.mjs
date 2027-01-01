// Node tests for the localization (D19): every user-visible string of the
// extension host has its Romanian translation.
//   - every `l10n.t(...)` in src/**/*.ts (the webview is monolingual English
//     and has no l10n) is a key of l10n/bundle.l10n.ro.json — read with the
//     TypeScript parser, so a string split over lines or quoted either way is
//     read as the compiler reads it; a first argument that is not a plain
//     string literal fails (no key can be checked for it);
//   - each translation keeps the placeholders ({0}, {1} …) of its key;
//   - every %key% of package.json is in package.nls.json, and every key of
//     package.nls.json is in package.nls.ro.json, and the reverse.
// Before this suite, 51 strings of the host had no translation: added
// feature by feature between July and November, nothing failed.
//   npm run test:l10n
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const bundle = json("l10n/bundle.l10n.ro.json");
const nls = json("package.nls.json");
const nlsRo = json("package.nls.ro.json");

function sources(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...sources(p));
    } else if (e.name.endsWith(".ts")) {
      out.push(p);
    }
  }
  return out;
}

/** every `l10n.t(...)` call: its file, line and first argument */
export function l10nCalls(file, text) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const calls = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "t" &&
      /(^|\.)l10n$/.test(node.expression.expression.getText(sf))
    ) {
      const arg = node.arguments[0];
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const literal = arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg));
      calls.push({ file, line, key: literal ? arg.text : null, args: node.arguments.length - 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return calls;
}

const placeholders = (s) => [...new Set([...s.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);

/** what only a reader of the repository can follow: a design document, a decision, a roadmap row */
const INTERNAL = /\bdocs\/[\w-]+|\bCLAUDE\.md\b|\((?:D|R|K|H)\d+\)/;

const calls = sources("src").flatMap((f) => l10nCalls(relative(".", f).replace(/\\/g, "/"), readFileSync(f, "utf8")));
const where = (c) => `${c.file}:${c.line}`;

test("the reader finds the calls the way the compiler reads them", () => {
  const sample = [
    'vscode.l10n.t("a {0}", x);',
    "l10n.t('single quoted');",
    'vscode.l10n.t(\n  "split over\\n lines \\"quoted\\""\n);',
    "vscode.l10n.t(`a template`);",
    "vscode.l10n.t(someVariable);",
    'other.t("not l10n");',
  ].join("\n");
  assert.deepEqual(
    l10nCalls("x.ts", sample).map((c) => [c.key, c.args]),
    [
      ["a {0}", 1],
      ["single quoted", 0],
      ['split over\n lines "quoted"', 0],
      ["a template", 0],
      [null, 0],
    ]
  );
});

test("the host has strings to translate (the reader is not blind)", () => {
  assert.ok(calls.length > 300, `only ${calls.length} l10n.t calls found under src/`);
  assert.ok(calls.some((c) => c.file === "src/actions.ts"));
});

test("every l10n.t takes a plain string literal (a key that can be looked up)", () => {
  const bad = calls.filter((c) => c.key === null).map(where);
  assert.deepEqual(bad, [], `l10n.t with a computed first argument:\n  ${bad.join("\n  ")}`);
});

test("every host string has its Romanian translation (l10n/bundle.l10n.ro.json)", () => {
  const missing = [...new Map(calls.filter((c) => c.key !== null && !(c.key in bundle)).map((c) => [c.key, c])).values()];
  assert.deepEqual(
    missing.map((c) => `${where(c)}  ${JSON.stringify(c.key)}`),
    [],
    `${missing.length} string(s) without a translation`
  );
});

test("each translation keeps its key's placeholders, and the call passes them", () => {
  const bad = [];
  for (const [key, ro] of Object.entries(bundle)) {
    if (typeof ro !== "string" || ro.trim() === "") {
      bad.push(`empty translation: ${JSON.stringify(key)}`);
    } else if (placeholders(key).join() !== placeholders(ro).join()) {
      bad.push(`${JSON.stringify(key)}: {${placeholders(key)}} vs {${placeholders(ro)}}`);
    }
  }
  for (const c of calls) {
    const ph = c.key === null ? [] : placeholders(c.key);
    const need = ph.length ? ph[ph.length - 1] + 1 : 0;
    if (c.args < need) {
      bad.push(`${where(c)}: uses {${need - 1}} with ${c.args} argument(s)`);
    }
  }
  assert.deepEqual(bad, []);
});

test("package.json's %keys% are in package.nls.json, and the two nls files have the same keys", () => {
  const used = [...readFileSync("package.json", "utf8").matchAll(/"%([^%"]+)%"/g)].map((m) => m[1]);
  assert.ok(used.length > 20, "package.json should reference its nls strings");
  assert.deepEqual(used.filter((k) => !(k in nls)), [], "referenced in package.json, missing from package.nls.json");
  assert.deepEqual(Object.keys(nls).filter((k) => !(k in nlsRo)), [], "missing from package.nls.ro.json");
  assert.deepEqual(Object.keys(nlsRo).filter((k) => !(k in nls)), [], "only in package.nls.ro.json");
  const bad = Object.keys(nls).filter((k) => k in nlsRo && placeholders(nls[k]).join() !== placeholders(nlsRo[k]).join());
  assert.deepEqual(bad, [], "placeholders differ");
});

test("no text shown to the user names an internal document", () => {
  const shown = [
    ...calls.filter((c) => c.key !== null).map((c) => [where(c), c.key]),
    ...Object.entries(bundle).map(([k, v]) => [`ro: ${k}`, v]),
    ...Object.entries(nls).map(([k, v]) => [`nls: ${k}`, v]),
    ...Object.entries(nlsRo).map(([k, v]) => [`nls ro: ${k}`, v]),
  ];
  assert.deepEqual(shown.filter(([, s]) => INTERNAL.test(s)), []);
  for (const s of ["the proposals (docs/03)", "see docs/quickuvm-schema-reference.md", "the env (H1)"]) {
    assert.ok(INTERNAL.test(s), s);
  }
});

console.log(`l10n: ${passed} tests passed (${calls.length} calls, ${new Set(calls.map((c) => c.key)).size} strings)`);
