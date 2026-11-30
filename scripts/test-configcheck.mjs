// Node tests for the PURE core of the model<->YAML validations
// (src/configcheck.ts): npm run test:configcheck
// The stake: emitting the diagnostics was completely untested — a regression here
// SILENTLY turns off the validation feedback in the editor (including the hard error
// that the generator refuses only at `generate`). NOTE 1.0: the subenvs+agents
// hybrid is LEGAL (H2 boundary agents) — the test checks the absence.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";
// the same `yaml` instance from node_modules; node identity is on
// Symbol.for (global), so parseDocument from here + isMap from the bundle coexist
import { parseDocument } from "yaml";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-configcheck-"));
const outFile = join(outDir, "configcheck.mjs");
await esbuild.build({
  // one bundle for the checks AND the switch that tells them which generator is
  // installed: the rules' module keeps that as its own state
  stdin: {
    contents:
      'export * from "./src/configcheck"; export { setGeneratorVersion } from "./src/quickuvm";',
    resolveDir: process.cwd(),
    loader: "ts",
  },
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
const { checkConfig, undrivenReset, RESET_CODE, WIDTH_CODE, setGeneratorVersion } = await import(
  pathToFileURL(outFile)
);

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

/** runs checkConfig on a YAML text + a minimal model */
function check(text, model, opts) {
  const ydoc = parseDocument(text);
  return { ...checkConfig(ydoc, ydoc.toJS() ?? {}, model, opts), text };
}

const MODEL = {
  modules: {
    soc_top: {
      ports: [
        { name: "clk", width: 1 },
        { name: "din", width: 8 },
        { name: "dout", width: 16 },
      ],
    },
  },
};

// The fixtures below say `reset: ''` on purpose: an ABSENT dut.reset is the
// generator's default `rst_n`, and MODEL's soc_top has no such port — which is the
// `reset-undriven` finding (its own tests are at the end of this file).
const kinds = (r) => r.findings.map((f) => f.kind);

test("clean config: zero findings, zero orphans", () => {
  const r = check(
    `dut: { name: soc_top, clock: clk, reset: '' }
agents:
  - name: a
    ports:
      inputs: [ { name: din, width: 8 } ]
`,
    MODEL
  );
  assert.deepEqual(kinds(r), []);
  assert.deepEqual(r.orphans, []);
});

test("hybrid subenvs + agents (H2 boundary agents): NO diagnostic", () => {
  const r = check(
    `dut: { name: top, reset: '' }
subenvs:
  - { name: u_a, config: a.quickuvm.yaml }
  - { name: u_b, config: b.quickuvm.yaml }
agents:
  - name: cmd
`,
    undefined
  );
  // quick-uvm >= 1.0.0 ACCEPTS composition with own agents at top
  assert.ok(!r.findings.some((f) => f.kind === "hybrid"),
    "the 'hybrid' diagnostic no longer exists (1.0: boundary agents are legal)");
});

test("wrong width: a warning with the quick-fix's code", () => {
  const r = check(
    `dut: { name: soc_top, reset: '' }
agents:
  - name: a
    ports:
      inputs: [ { name: din, width: 16 } ]
`,
    MODEL
  );
  const w = r.findings.find((f) => f.kind === "width-mismatch");
  assert.ok(w, "width-mismatch is missing");
  assert.equal(w.severity, "warning");
  assert.equal(w.code, `${WIDTH_CODE}:a:din:8`);
  // `agent` entered params for the status decorations (src/status.ts)
  assert.deepEqual(w.params, { port: "din", declared: 16, expected: 8, agent: "a" });
  // the span falls on the port entry
  assert.match(r.text.slice(w.span[0], w.span[1]), /din/);
});

test("default width: no width in the YAML means 1 (a mismatch on din=8)", () => {
  const r = check(
    `dut: { name: soc_top, reset: '' }
agents:
  - name: a
    ports:
      inputs: [ { name: din } ]
`,
    MODEL
  );
  const w = r.findings.find((f) => f.kind === "width-mismatch");
  assert.equal(w?.params.declared, 1);
  assert.equal(w?.params.expected, 8);
});

test("a port claimed by two agents: an ERROR on the second", () => {
  const r = check(
    `dut: { name: soc_top, reset: '' }
agents:
  - name: a
    ports:
      inputs: [ { name: din, width: 8 } ]
  - name: b
    ports:
      inputs: [ { name: din, width: 8 } ]
`,
    MODEL
  );
  const c = r.findings.find((f) => f.kind === "port-claimed");
  assert.ok(c, "port-claimed is missing");
  assert.equal(c.severity, "error");
  assert.deepEqual(c.params, { port: "din", agent: "a" });
});

test("a port gone from the model: warning + orphan (graceful invalidation)", () => {
  const r = check(
    `dut: { name: soc_top, reset: '' }
agents:
  - name: a
    ports:
      inputs: [ { name: gone, width: 4 } ]
`,
    MODEL
  );
  const o = r.findings.find((f) => f.kind === "port-orphan");
  assert.ok(o);
  assert.equal(o.severity, "warning");
  assert.deepEqual(r.orphans, ["gone"]);
});

test("waived + mapped: an ERROR on dut.unverified_ports (the 1.0 wall)", () => {
  const r = check(
    `dut: { name: soc_top, reset: '', unverified_ports: [ din ] }
agents:
  - name: a
    ports:
      inputs: [ { name: din, width: 8 } ]
`,
    MODEL
  );
  const i = r.findings.find((f) => f.kind === "ignored-and-mapped");
  assert.ok(i);
  // quick-uvm 1.0 REFUSES at generate ("connected by agent ... Remove it from
  // one side") -> the diagnostic replicates the wall with error severity
  assert.equal(i.severity, "error");
  assert.deepEqual(i.params, { port: "din", agent: "a" });
});

test("a dut that does not exist in the model: warning; without a model, silence", () => {
  // (`reset: ''`: the reset rule is YAML-internal and has its own tests below)
  const r = check(`dut: { name: nope, reset: '' }\n`, MODEL);
  assert.deepEqual(kinds(r), ["dut-missing"]);
  const noModel = check(`dut: { name: nope, reset: '' }\n`, undefined);
  assert.deepEqual(kinds(noModel), []);
});

// --- docs/08 R3: analysis endpoints that name no agent --------------------------
test("R3: scoreboard source/monitor and coverage naming an unknown agent are errors", () => {
  const r = check(
    `dut: { name: soc_top, reset: '' }
agents:
  - name: a
    ports:
      inputs: [ { name: din, width: 8 } ]
analysis:
  scoreboards:
    - { name: sbd, source: a, monitor: ghost }
    - { name: x, source: blk.p, monitor: blk.q }
  coverage: [ a, { agent: nobody, coverpoints: [] } ]
subenvs: [ { name: blk, config: blk.quickuvm.yaml } ]
`,
    MODEL
  );
  const sb = r.findings.filter((f) => f.kind === "sb-unknown-agent");
  assert.equal(sb.length, 1, "the cross-block scoreboard (blk.p / blk.q) is NOT checked here");
  assert.equal(sb[0].severity, "error");
  assert.deepEqual(sb[0].params, { sb: "sbd", field: "monitor", agent: "ghost", named: 1, node: "sbd" });
  assert.ok(sb[0].span, "the span points at the offending entry");
  const cov = r.findings.filter((f) => f.kind === "cov-unknown-agent");
  assert.equal(cov.length, 1, "the plain `a` entry is fine, the rich `nobody` one is not");
  assert.deepEqual(cov[0].params, { agent: "nobody" });
  assert.equal(cov[0].severity, "error");
});

test("R3: no finding when every endpoint names a declared agent; works without a model", () => {
  const text = `dut: { name: soc_top, reset: '' }
agents:
  - { name: a, ports: { inputs: [ { name: din, width: 8 } ] } }
  - { name: b, ports: { outputs: [ { name: sum, width: 8 } ] } }
analysis:
  scoreboards: [ { name: sbd, source: a, monitor: b } ]
  coverage: [ b ]
`;
  assert.deepEqual(kinds(check(text, MODEL)).filter((k) => /unknown/.test(k)), []);
  const noModel = check(text.replace("monitor: b", "monitor: zz"), undefined);
  assert.deepEqual(kinds(noModel), ["sb-unknown-agent"], "a YAML-internal rule, model or not");
});

test("R3 (review): an UNNAMED scoreboard is reported as un-named, with the diagram id of its box", () => {
  const r = check(
    `dut: { name: soc_top, reset: '' }
agents:
  - { name: a, ports: { inputs: [ { name: din, width: 8 } ] } }
analysis:
  scoreboards:
    - { name: sbd, source: a }
    - { source: ghost }
    - { monitor: ghost }
`,
    MODEL
  );
  const f = r.findings.filter((x) => x.kind === "sb-unknown-agent");
  assert.equal(f.length, 2);
  // #2 is unnamed: drawn as the SECOND `sbd` -> `sb:sbd#2`; a by-name delete must not be offered
  assert.deepEqual(f[0].params, { sb: "sbd", field: "source", agent: "ghost", named: 0, node: "sbd#2" });
  // #3 has no source: not drawn at all (no `node`), still reported
  assert.deepEqual(f[1].params, { sb: "sbd", field: "monitor", agent: "ghost", named: 0 });
});

// --- reset-undriven (Nov 2026): the tutorial bench did not elaborate. quick-uvm
// 1.1.0 wires the DUT's reset to `<first agent>_if_inst.<reset>` unless the
// single-reset mapping is `external: true` or an agent declares the port — and
// validates none of it (exit 0). Every shape below was generated and inspected.

const RST_MODEL = {
  modules: {
    buf: {
      ports: [
        { name: "clk", width: 1 },
        { name: "rst_n", width: 1 },
        { name: "din", width: 8 },
      ],
    },
  },
};
const AGENT = `agents:
  - name: cmd
    ports:
      inputs: [ { name: din, width: 8 } ]
`;
const undriven = (r) => r.findings.filter((f) => f.kind === "reset-undriven");

test("reset-undriven: the OLD Architect shape (dut.reset set, nobody drives it) is an error with a fix", () => {
  const r = check(`dut: { name: buf, clock: clk, reset: rst_n }\n${AGENT}`, RST_MODEL);
  const f = undriven(r);
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "error", "the bench does not elaborate");
  assert.deepEqual(f[0].params, { port: "rst_n", repair: "external" });
  assert.equal(f[0].code, `${RESET_CODE}:external:rst_n`, "the quick-fix reads repair + port from the code");
  // the span is the `dut.reset` VALUE — where the Problems entry lands
  assert.equal(r.text.slice(f[0].span[0], f[0].span[1]), "rst_n");
  // a YAML-internal rule: the same without a model, and with zero agents yet
  assert.equal(undriven(check(`dut: { name: buf, reset: rst_n }\n${AGENT}`, undefined)).length, 1);
  assert.equal(undriven(check(`dut: { name: buf, reset: rst_n }\n`, RST_MODEL)).length, 1);
  // polarity alone does not drive anything
  assert.equal(
    undriven(check(`dut: { name: buf, reset: rst_n }\nreset: { active_low: false }\n${AGENT}`, RST_MODEL)).length,
    1
  );
});

test("reset-undriven: the three driven shapes are clean", () => {
  // 1. the testbench top drives it — what setDut writes now
  assert.deepEqual(
    kinds(check(`dut: { name: buf, clock: clk, reset: rst_n }\nreset: { external: true }\n${AGENT}`, RST_MODEL)),
    []
  );
  // 2. an agent declares the port, on any side (the interface then has the signal)
  for (const side of ["inputs", "outputs", "inouts"]) {
    const r = check(
      `dut: { name: buf, reset: rst_n }
agents:
  - name: cmd
    ports:
      inputs: [ { name: din, width: 8 } ]
  - name: rsp
    ports:
      ${side}: [ { name: rst_n } ]
`,
      RST_MODEL
    );
    assert.deepEqual(undriven(r), [], `declared in a NON-primary agent's ${side}`);
  }
  // 3. a reset LIST: tb_top drives every domain
  assert.deepEqual(
    undriven(check(`dut: { name: buf, reset: rst_n }\nreset:\n  - { name: rst_n }\n${AGENT}`, RST_MODEL)),
    []
  );
  // no reset port at all
  assert.deepEqual(undriven(check(`dut: { name: buf, reset: '' }\n${AGENT}`, RST_MODEL)), []);
});

test("reset-undriven: an ABSENT dut.reset is the generator's default `rst_n`", () => {
  // quick-uvm defaults the key to rst_n and emits the same dangling reference
  const absent = check(`dut: { name: buf, clock: clk }\n${AGENT}`, RST_MODEL);
  assert.deepEqual(undriven(absent).map((f) => f.params.port), ["rst_n"]);
  assert.ok(undriven(absent)[0].span, "no dut.reset node: the span falls back to dut.name");
});

test("reset-undriven (review): a port the model's DUT does not have is STILL reported, with the other repair", () => {
  // The generated top is just as broken (`.rst_n(cmd_if_inst.rst_n)`, exit 0) —
  // the first cut stayed silent here and hid the very bug. But `external: true`
  // cannot repair a pin that is not there: the repair is `dut.reset: ''`.
  for (const text of [
    `dut: { name: soc_top, clock: clk }\n${AGENT}`, // key absent -> rst_n
    `dut: { name: soc_top, reset: rst_n }\n${AGENT}`,
  ]) {
    const f = undriven(check(text, MODEL));
    assert.equal(f.length, 1);
    assert.deepEqual(f[0].params, { port: "rst_n", repair: "clear", why: "no-port" });
    assert.equal(f[0].code, `${RESET_CODE}:clear:rst_n`);
    assert.equal(f[0].severity, "error");
  }
  // a typo is the same shape (the DUT has `clk`, `din`, `dout`)
  assert.deepEqual(
    undriven(check(`dut: { name: soc_top, reset: rstn }\n${AGENT}`, MODEL))[0].params,
    { port: "rstn", repair: "clear", why: "no-port" }
  );
  // the pure subsystem shells of the other tests (`dut: { name: top }` + subenvs)
  // stay silent: they instantiate no DUT of their own
  assert.deepEqual(
    undriven(check(`dut: { name: soc_top }\nsubenvs: [ { name: u, config: u.yaml } ]\n`, MODEL)),
    []
  );
});

test("reset-undriven (review): `reset_port` — the top cannot be the answer, clear dut.reset", () => {
  // an agent drives the reset through its own port; quick-uvm REFUSES
  // `external: true` next to it, so that repair would trade one error for another
  const text = `dut: { name: buf, clock: clk }
agents:
  - name: cmd
    reset_port: arst
    ports:
      inputs: [ { name: din, width: 8 }, { name: arst } ]
`;
  const f = undriven(check(text, undefined));
  assert.deepEqual(f.map((x) => x.params), [{ port: "rst_n", repair: "clear", why: "reset-port" }]);
  // naming the port the agent drives is clean (the agent declares it)
  assert.deepEqual(undriven(check(text.replace("clock: clk", "clock: clk, reset: arst"), undefined)), []);
  assert.deepEqual(undriven(check(text.replace("clock: clk", "clock: clk, reset: ''"), undefined)), []);
});

test("reset-undriven: a plain reset mapping under a clock LIST (docs/08 R24's hazard) is reported", () => {
  // quick-uvm's multi-domain path reads only a reset list or `external: true`:
  // with the plain mapping it generates no reset at all, exit 0. The same
  // finding names it, and its `external` repair is one of the two ways out.
  const cfg = {
    dut: { name: "bridge", clock: "clk", reset: "rst_n" },
    clock: [{ name: "clk" }, { name: "fast_clk" }],
    agents: [{ name: "a", clock: "fast_clk", ports: { inputs: [{ name: "req", width: 1 }] } }],
  };
  assert.deepEqual(undrivenReset(cfg), { port: "rst_n", repair: "external" });
  assert.equal(undrivenReset({ ...cfg, reset: { external: true } }), null);
  assert.equal(undrivenReset({ ...cfg, reset: [{ name: "rst_n", clock: "clk" }] }), null);
});

test("reset-undriven: silent where the YAML cannot tell, or the generator wires no reset", () => {
  // combinational: quick-uvm connects no reset and REFUSES `external: true` on it
  assert.equal(undrivenReset({ dut: { name: "buf", reset: "rst_n", combinational: true } }), null);
  // (review) kind: selftest has a DUT-less top, kind: vip has no top at all
  for (const kind of ["selftest", "vip"]) {
    assert.equal(
      undrivenReset({ kind, dut: { name: "buf", reset: "rst_n" }, agents: [{ name: "a" }] }),
      null,
      kind
    );
  }
  // (review) hostile shapes do not throw: null entries, ports as plain strings
  assert.deepEqual(
    undrivenReset({ dut: { name: "buf", reset: "rst_n" }, agents: [null, { name: "a", ports: { inputs: ["din", null] } }] }),
    { port: "rst_n", repair: "external" }
  );
  // (review) `external: yes` is a boolean to the generator's YAML 1.1 loader
  assert.equal(
    undrivenReset({ dut: { name: "buf", reset: "rst_n" }, reset: { external: "yes" }, agents: [{ name: "a" }] }),
    null
  );
  assert.equal(undrivenReset({ dut: { name: "buf", reset: "rst_n" }, reset: null, agents: [{ name: "a" }] })?.port, "rst_n");
  // a PURE subsystem top instantiates no DUT of its own (its dut.reset is ignored) ...
  assert.equal(
    undrivenReset({ dut: { name: "sys", reset: "rst_n" }, subenvs: [{ name: "u_a", config: "a.yaml" }] }),
    null
  );
  // ... a HYBRID top (boundary agents) does
  assert.deepEqual(
    undrivenReset({
      dut: { name: "sys", reset: "rst_n" },
      subenvs: [{ name: "u_a", config: "a.yaml" }],
      agents: [{ name: "edge", ports: { inputs: [{ name: "z" }] } }],
    }),
    { port: "rst_n", repair: "external" }
  );
  // a `from_vip` agent: its ports live in the VIP manifest, not in this file
  assert.equal(
    undrivenReset({ dut: { name: "buf", reset: "rst_n" }, agents: [{ name: "io", from_vip: "v.qvip" }] }),
    null
  );
  // no dut yet: nothing to say
  assert.equal(undrivenReset({}), null);
  assert.equal(undrivenReset({ dut: {} }), null);
});

// ---- decision D28: the sequences a gesture elsewhere left unusable
test("sequence-unusable: a selector, a virtual-sequence step and a library entry QuickUVM would refuse", () => {
  const base = (agentExtra, tail) => `dut: { name: soc_top, reset: '' }
agents:
  - name: a
    interface: a_if
    sequence_item: a_item
${agentExtra}    ports:
      inputs: [ { name: din, width: 8 }, { name: mode, width: 2, enum: { P: 0, Q: 1 } } ]
      outputs: [ { name: dout, width: 16, randomize: false } ]
    sequences:
      - { name: one }
      - { name: walk, kind: incrementing, field: din }
      - { name: box, kind: nested, steps: [ one, one ] }
${tail}`;
  const good = base("", `tests:
  - { name: t1, sequence: { agent: a, name: box } }
  - { name: t2, sequence: { agent: a, name: one, count: 3 } }
virtual_sequences:
  - { name: v, body: [ { agent: a, sequence: walk }, { agent: a, sequence: a_seq } ] }
`);
  const only = (r) => r.findings.filter((f) => f.kind === "sequence-unusable").map((f) => f.params);
  assert.deepEqual(only(check(good, MODEL)), [], "a legal library, selector and step");

  // the agent made passive under a test and a virtual sequence that use it
  const passive = only(check(good.replace("    interface: a_if\n", "    interface: a_if\n    active: false\n"), MODEL));
  assert.deepEqual(passive.map((p) => [p.what, p.owner, p.why]), [
    ["test", "t1", "passive"], ["test", "t2", "passive"], ["vseq", "v", "passive"], ["vseq", "v", "passive"],
  ]);
  // a responder (a proactive one is exempt), a replicated agent
  const resp = base("    mode: responder\n", "tests:\n  - { name: t1, sequence: { agent: a, name: one } }\n");
  assert.deepEqual(only(check(resp, MODEL)).map((p) => p.why), ["responder"]);
  assert.deepEqual(only(check(resp.replace("mode: responder", "mode: responder\n    proactive: true"), MODEL)), []);
  const repl = base("    replicas: 2\n", "tests:\n  - { name: t1, sequence: { agent: a, name: one } }\n");
  assert.deepEqual(only(check(repl, MODEL)).map((p) => p.why), ["multi-instance"]);
  // names that are not there; a count on a nested sequence
  const names = base("", `tests:
  - { name: t1, sequence: { agent: zz, name: one } }
  - { name: t2, sequence: { agent: a, name: nope } }
  - { name: t3, sequence: { agent: a, name: box, count: 2 } }
virtual_sequences:
  - { name: v, body: [ { agent: a, sequence: nope } ] }
`);
  assert.deepEqual(only(check(names, MODEL)).map((p) => [p.owner, p.why]), [
    ["t1", "unknown-agent"], ["t2", "unknown-sequence"], ["t3", "count-on-nested"], ["v", "unknown-sequence"],
  ]);
  // the library itself: a stepped field that got an enum, a step that is nested or gone
  const lib = base("", "").replace("field: din", "field: mode").replace("steps: [ one, one ]", "steps: [ one, gone ]");
  const libIssues = check(lib, MODEL).findings.filter((f) => f.kind === "sequence-unusable");
  assert.deepEqual(libIssues.map((f) => [f.params.owner, f.params.why, f.params.detail]), [
    ["walk", "field", "mode"], ["box", "step", "gone"],
  ]);
  assert.ok(libIssues.every((f) => f.severity === "error" && f.span), "an error, on the entry");
  assert.equal(lib.slice(...libIssues[0].span).includes("walk"), true, "the span is the library entry");
  // a file being typed never throws
  for (const junk of [
    // (shapes the parser's own shape check lets through: `sequences` and a
    // test's `sequence` are not among the lists it reports)
    "dut: { name: soc_top, reset: '' }\nagents: [ { name: a, sequences: 5 } ]\ntests: [ { name: t, sequence: 5 } ]\n",
    "dut: { name: soc_top, reset: '' }\nagents:\n  - { name: a, sequences: [ null, x, { kind: nested } ] }\nvirtual_sequences: [ { name: v, body: 7 } ]\n",
  ]) {
    assert.doesNotThrow(() => check(junk, undefined), junk);
  }
});

test("sequence-unusable (second review): no false error on a configuration that generates", () => {
  const only = (r) => r.findings.filter((f) => f.kind === "sequence-unusable").map((f) => [f.params.what, f.params.why]);
  // a YAML merge key: the generator resolves it, this parser does not — not judged
  const merged = `dut: { name: soc_top, reset: '' }
agents:
  - <<: &common { sequences: [ { name: a_burst } ] }
    name: a
    interface: a_if
    sequence_item: a_item
    ports: { inputs: [ { name: din, width: 8 } ] }
tests:
  - { name: t1, sequence: { agent: a, name: a_burst } }
`;
  assert.deepEqual(only(check(merged, MODEL)), []);
  // YAML 1.1 booleans and explicit nulls, read the generator's way
  const hybrid = `dut: { name: soc_top, reset: '' }
agents:
  - name: a
    interface: a_if
    sequence_item: a_item
    mode: responder
    proactive: yes
    ports:
      inputs: [ { name: din, width: 8, enum: , type: null } ]
    sequences:
      - { name: one }
      - { name: walk, kind: incrementing, field: din }
tests:
  - { name: t1, sequence: { agent: a, name: one } }
`;
  assert.deepEqual(only(check(hybrid, MODEL)), []);
  // ... and `active: no` IS passive
  assert.deepEqual(only(check(hybrid.replace("mode: responder\n    proactive: yes", "active: no"), MODEL)), [["test", "passive"]]);
  // a virtual sequence's finding sits on the STEP, not on the whole entry
  const steps = `dut: { name: soc_top, reset: '' }
agents:
  - { name: a, interface: a_if, sequence_item: a_item, ports: { inputs: [ { name: din, width: 8 } ] } }
virtual_sequences:
  - name: v
    body:
      - { agent: a, sequence: a_seq }
      - { agent: a, sequence: nope }
`;
  const f = check(steps, MODEL).findings.filter((x) => x.kind === "sequence-unusable");
  assert.equal(f.length, 1);
  assert.equal(steps.slice(...f[0].span), "{ agent: a, sequence: nope }");
});

// ---- a constraint with its own closing semicolon (QuickUVM#131)
test("constraint-semicolon: what quick-uvm renders is reported, what it refuses or ignores is not", () => {
  const cfg = (inputs, extra = "") => `dut: { name: soc_top, reset: '' }
agents:
  - name: a
    interface: a_if
    sequence_item: a_item
${extra}    ports:
      inputs: [ ${inputs} ]
      outputs: [ { name: dout, width: 16, randomize: false } ]
`;
  const only = (r) => r.findings.filter((f) => f.kind === "constraint-semicolon");
  // legal files first: no semicolon, a semicolon INSIDE; and a `;` that the
  // generator's own does NOT double, because a comment is not code — after a
  // closing `//` comment the generator's lands inside the comment, so the
  // user's is the one that ends the statement (review: an ERROR on files that
  // compile, and a repair that broke them)
  for (const legal of [
    cfg("{ name: din, width: 8, constraint: 'din != 0' }"),
    cfg("{ name: din, width: 8, constraint: 'din != 0; din != 3' }"),
    cfg("{ name: din, width: 8, constraint: 'din != 0; // was: din != 3;' }"),
    cfg("{ name: din, width: 8 }", "    constraints:\n      - |\n        din != 0\n        // din != 3;\n"),
    cfg("{ name: din, width: 8 }", "    constraints: [ 'din != 0 /* a; b; */' ]\n"),
    // not this finding (the generator's `;` after a `}` is its own matter)
    cfg("{ name: din, width: 8, constraint: 'if (din > 2) { din != 5; }' }"),
    cfg("{ name: din, width: 8 }", "    constraints: [ 'din != 0', 'din < 200' ]\n"),
    cfg("{ name: din, width: 8 }"),
  ]) {
    assert.deepEqual(only(check(legal, MODEL)), [], legal);
  }
  // a port's own constraint: an error on the scalar, with the quick-fix code
  const port = check(cfg("{ name: din, width: 8, constraint: 'din != 0;' }"), MODEL);
  const [pf] = only(port);
  assert.deepEqual(pf.params, { agent: "a", port: "din" });
  assert.equal(pf.severity, "error");
  assert.equal(pf.code, "quickuvm.constraint-semicolon");
  assert.equal(port.text.slice(...pf.span), "'din != 0;'", "the span is the constraint itself");
  // the generator's `;` comes AFTER a closing block comment: still doubled
  assert.equal(only(check(cfg("{ name: din, width: 8, constraint: 'din != 0; /* why */' }"), MODEL)).length, 1);
  assert.equal(only(check(cfg("{ name: din, width: 8, constraint: 'if (din > 2) { din != 5; };' }"), MODEL)).length, 1);
  // trailing white space counts: quick-uvm renders `din != 0; ;`
  assert.equal(only(check(cfg("{ name: din, width: 8, constraint: 'din != 0; ' }"), MODEL)).length, 1);
  // the agent's list: one finding per entry that ends with one, on the entry
  const list = check(cfg("{ name: din, width: 8 }", "    constraints: [ 'din != 0;', 'din < 200', 'din != 7;' ]\n"), MODEL);
  assert.deepEqual(only(list).map((f) => f.params), [{ agent: "a", index: 0 }, { agent: "a", index: 2 }]);
  assert.deepEqual(only(list).map((f) => list.text.slice(...f.span)), ["'din != 0;'", "'din != 7;'"]);
  // a passive agent's item is generated too
  assert.equal(only(check(cfg("{ name: din, width: 8, constraint: 'din != 0;' }", "    active: false\n"), MODEL)).length, 1);
  // NOT this finding — probed on quick-uvm 1.3.0: a non-randomized input with a
  // constraint and a constraint on an output are REFUSED for that reason; a
  // constraint on an inout is accepted and rendered nowhere
  assert.deepEqual(only(check(cfg("{ name: din, width: 8, randomize: false, constraint: 'din != 0;' }"), MODEL)), []);
  assert.deepEqual(only(check(cfg("{ name: din, width: 8, randomize: no, constraint: 'din != 0;' }"), MODEL)), []);
  // … as the generator READS false: pydantic's lax boolean, and `rand_mode`
  for (const off of ["randomize: 0", "randomize: '0'", "randomize: f", "randomize: 'off'", "rand_mode: false"]) {
    assert.deepEqual(only(check(cfg(`{ name: din, width: 8, ${off}, constraint: 'din != 0;' }`), MODEL)), [], off);
  }
  const elsewhere = cfg("{ name: din, width: 8 }")
    .replace("{ name: dout, width: 16, randomize: false }", "{ name: dout, width: 16, randomize: false, constraint: 'dout != 0;' }")
    .replace("      outputs:", "      inouts: [ { name: io, constraint: 'io != 0;' } ]\n      outputs:");
  assert.notEqual(elsewhere, cfg("{ name: din, width: 8 }"));
  assert.deepEqual(only(check(elsewhere, MODEL)), []);
  // a merge key is resolved by the generator and not here: the file is not judged
  const merged = cfg("{ <<: *p, name: din, constraint: 'din != 0;' }").replace("agents:", "x: &p { width: 8 }\nagents:");
  assert.deepEqual(only(check(merged, MODEL)), []);
  const mergedBlock = `x: &p { width: 8 }\n${cfg("{ name: din, constraint: 'din != 0;' }")}`.replace(
    "    interface: a_if\n", "    <<: *p\n    interface: a_if\n");
  assert.ok(mergedBlock.includes("<<: *p"));
  assert.deepEqual(only(check(mergedBlock, MODEL)), []);
  // a shift in a constraint is not a merge key
  assert.equal(only(check(cfg("{ name: din, width: 8, constraint: 'din << 1 != 0;' }"), MODEL)).length, 1);
  // a file being typed never throws
  for (const junk of [
    cfg("{ name: din, constraint: 5 }"),
    cfg("{ name: din, constraint: }"),
    cfg("{ name: din }", "    constraints: 'din != 0;'\n"),
    cfg("{ name: din }", "    constraints: [ 5, ~, { a: 1 } ]\n"),
    // shapes that threw elsewhere in checkConfig (review): every list and mapping it walks
    cfg("{ name: din }") + "subenvs:\n  -\n",
    cfg("{ name: din }") + "subenvs: 5\n",
    cfg("{ name: din }") + "analysis:\n  scoreboards:\n    -\n",
    cfg("{ name: din }") + "analysis: { scoreboards: 5, coverage: 5 }\n",
    cfg("{ name: din }") + "analysis: 5\n",
    "dut: { name: soc_top, unverified_ports: 5 }\nagents: 5\n",
    "dut: 5\nagents:\n  - 5\n  - { name: a, ports: 5 }\n  - { name: b, ports: { inputs: 5, outputs: [ 5 ] } }\n",
    "5\n",
    "- a\n- b\n",
    // a SYNTAX error: the host still calls checkConfig on what could be read
    // (the merge-key test once stringified the document, which throws on one)
    cfg("{ name: din }", "    constraints: [ 5, , { a: 1 } ]\n"),
    cfg("{ name: din, constraint: 'din != 0;"),
    cfg("5, ~"),
  ]) {
    assert.doesNotThrow(() => check(junk, MODEL), junk);
    assert.deepEqual(only(check(junk, MODEL)), [], junk);
  }
});

// ---- two enumerations of one package that share a value name (QuickUVM#130)
test("enum-clash: value names meet where the typedefs share a package — flat: the bench, packaged: the agent", () => {
  const E = "enum: { IDLE: 0, GO: 1 }";
  const agent = (name, ins, outs, tail = "") => `  - name: ${name}
    interface: ${name}_if
    sequence_item: ${name}_item
    ports:
      inputs: [ ${ins} ]
      outputs: [ ${outs} ]
${tail}`;
  const bench = (head, ...agents) => `dut: { name: soc_top, reset: '' }\n${head}agents:\n${agents.join("")}`;
  const only = (r) => r.findings.filter((f) => f.kind === "enum-clash");
  const two = (head, bEnum = E) => bench(head,
    agent("a", `{ name: a_op, width: 2, ${E} }`, "{ name: a_q, width: 2, randomize: false }"),
    agent("b", `{ name: b_op, width: 2, ${bEnum} }`, "{ name: b_q, width: 2, randomize: false }"));

  // legal files first: distinct names; no enum; the same names in two PACKAGED
  // agents (each has its own package — compiled clean on Xcelium)
  for (const legal of [
    two("", "enum: { B_IDLE: 0, B_GO: 1 }"),
    two("", "enum: { idle: 0, go: 1 }"), // SystemVerilog is case-sensitive
    two("layout: packaged\n"),
    two("layout: packaged\nkind: vip\n"),
    two("layout: packaged\nkind: selftest\n"),
    bench("", agent("a", "{ name: a_op, width: 2 }", "{ name: a_q, width: 2, randomize: false }")),
  ]) {
    assert.deepEqual(only(check(legal, MODEL)), [], legal);
  }
  // flat (the default, and spelled out): the later port, naming the earlier one
  for (const head of ["", "layout: flat\n"]) {
    const r = check(two(head), MODEL);
    const [f, ...rest] = only(r);
    assert.deepEqual(rest, []);
    assert.deepEqual(f.params, { agent: "b", port: "b_op", otherAgent: "a", otherPort: "a_op", values: "IDLE, GO" });
    assert.equal(f.severity, "error");
    assert.equal(r.text.slice(...f.span), "{ IDLE: 0, GO: 1 }", "the span is the later enum");
    assert.ok(r.text.slice(0, f.span[0]).includes("b_op"), "… of the LATER port");
  }
  // only the names both declare are listed
  assert.deepEqual(only(check(two("", "enum: { B_IDLE: 0, GO: 1, STOP: 2 }"), MODEL)).map((f) => f.params.values), ["GO"]);
  // an input against an OUTPUT (both get a typedef); an inout gets none
  const inOut = bench("",
    agent("a", `{ name: a_op, width: 2, ${E} }`, "{ name: a_q, width: 2, randomize: false }"),
    agent("b", "{ name: b_op, width: 2 }", `{ name: b_q, width: 2, randomize: false, ${E} }`));
  assert.deepEqual(only(check(inOut, MODEL)).map((f) => [f.params.port, f.params.otherPort]), [["b_q", "a_op"]]);
  const inout = bench("",
    agent("a", `{ name: a_op, width: 2, ${E} }`, "{ name: a_q, width: 2, randomize: false }", `      inouts: [ { name: io, ${E} } ]\n`));
  assert.deepEqual(only(check(inout, MODEL)), []);
  // one agent, two ports: one file, so it clashes in EITHER layout. The generator
  // declares outputs before inputs, so the input is the later one.
  for (const head of ["", "layout: packaged\n"]) {
    const one = bench(head, agent("a", `{ name: op, width: 2, ${E} }, { name: mode, width: 2, enum: { IDLE: 0, FAST: 1 } }`,
      `{ name: q, width: 2, randomize: false, enum: { FAST: 0, SLOW: 1 } }`));
    assert.deepEqual(only(check(one, MODEL)).map((f) => [f.params.port, f.params.otherPort, f.params.values]), [
      ["mode", "op", "IDLE"], ["mode", "q", "FAST"],
    ]);
  }
  // three agents: each later port against the FIRST declaration of the name
  const three = bench("",
    agent("a", `{ name: a_op, width: 2, ${E} }`, ""),
    agent("b", `{ name: b_op, width: 2, ${E} }`, ""),
    agent("c", `{ name: c_op, width: 2, ${E} }`, ""));
  assert.deepEqual(only(check(three, MODEL)).map((f) => [f.params.port, f.params.otherPort]), [["b_op", "a_op"], ["c_op", "a_op"]]);
  // a flat `kind: vip` is refused by the generator; read like a packaged one anyway
  assert.deepEqual(only(check(two("kind: vip\n"), MODEL)), []);
  // A FLAT BLOCK CONFIG THAT A PARENT COMPOSES (the host knows, `composedChild`):
  // through the parent each agent has its own package and two agents compile —
  // a warning that says so, not an error (review; generated). Inside ONE agent
  // it is the same file either way: still an error.
  const viaParent = only(check(two(""), MODEL, { composedChild: true }));
  assert.deepEqual(viaParent.map((f) => [f.severity, f.params.composed, f.params.port]), [["warning", 1, "b_op"]]);
  const oneAgent = bench("", agent("a", `{ name: op, width: 2, ${E} }, { name: mode, width: 2, ${E} }`, ""));
  assert.deepEqual(only(check(oneAgent, MODEL, { composedChild: true })).map((f) => [f.severity, f.params.composed]),
    [["error", undefined]]);
  // a merge key is not judged; a file being typed never throws
  assert.deepEqual(only(check(two("x: &p { width: 2 }\n").replace("{ name: b_op,", "{ <<: *p, name: b_op,"), MODEL)), []);
  for (const junk of [
    two("", "enum: 5"), two("", "enum: [ IDLE, GO ]"), two("", "enum:"), two("", "enum: { }"),
  ]) {
    assert.doesNotThrow(() => check(junk, MODEL), junk);
    assert.deepEqual(only(check(junk, MODEL)), [], junk);
  }
  // a SYNTAX error: no throw (what the parser could still read is judged)
  assert.doesNotThrow(() => check(two("", "enum: { IDLE: 0,"), MODEL));
});

// ---- the sole scoreboard on an agent that is not the first (QuickUVM#137)
test("sb-source-not-first: the only single-stream scoreboard on another agent than the first", () => {
  const bench = (sbs, extra = "") => `dut: { name: soc_top, clock: clk, reset: '' }
${extra}agents:
  - name: a
    interface: a_if
    sequence_item: a_item
    ports: { inputs: [ { name: din, width: 8 } ] }
  - name: b
    interface: b_if
    sequence_item: b_item
    ports: { outputs: [ { name: dout, width: 16 } ] }
analysis:
  scoreboards:
${sbs.map((s) => `    - ${s}`).join("\n")}
`;
  const only = (r) => r.findings.filter((f) => f.kind === "sb-source-not-first");
  const bad = check(bench(["{ name: sb1, source: b }"]), MODEL);
  const [f] = only(bad);
  assert.equal(only(bad).length, 1);
  assert.equal(f.severity, "error");
  assert.deepEqual(f.params, { sb: "sb1", named: 1, agent: "b", first: "a", node: "sb1" });
  // the quick fix needs the agent to move: it is in the code
  assert.equal(f.code, "quickuvm.sb-source-not-first:b");
  // on the `source` value, where the user reads the name
  assert.equal(bad.text.slice(...f.span), "b");
  // an unnamed entry is drawn as `sbd`
  const [u] = only(check(bench(["{ source: b }"]), MODEL));
  assert.deepEqual(u.params, { sb: "sbd", named: 0, agent: "b", first: "a", node: "sbd" });
  // not this shape
  for (const [why, sbs, extra] of [
    ["on the first agent", ["{ name: sb1, source: a }"]],
    ["two scoreboards", ["{ name: sb1, source: b }", "{ name: sb2, source: a }"]],
    ["two-stream", ["{ name: sb1, source: b, monitor: a }"]],
    ["a source that names nobody (sb-unknown-agent)", ["{ name: sb1, source: nobody }"]],
    ["a VIP", ["{ name: sb1, source: b }"], "kind: vip\n"],
  ]) {
    assert.deepEqual(only(check(bench(sbs, extra ?? ""), MODEL)), [], why);
  }
  // a merge key: the entry read here may not be the one generated
  const merged = bench(["{ name: sb1, source: b }"], "x: &p { active: false }\n").replace(
    "  - name: b\n", "  - <<: *p\n    name: b\n");
  assert.deepEqual(only(check(merged, MODEL)), []);
  // junk, with and without a syntax error: no throw
  for (const junk of [
    bench(["5"]), bench([""]), bench(["{ source: }"]), bench(["{ name: sb1, source: b"]),
    "agents: 5\nanalysis:\n  scoreboards:\n    - { source: b }\n",
    // a `source` that is not a string (it threw in the cross-block test, and
    // took every finding of the file with it)
    bench(["{ source: 7 }"]), bench(["{ source: [ b ] }"]), bench(["{ source: { b: 1 } }"]),
    bench(["{ name: sb1, source: a, monitor: 7 }"]),
  ]) {
    assert.doesNotThrow(() => check(junk, MODEL), junk);
  }
  // the first agent is the first ENTRY: with a null in front the generator
  // refuses the file, and the finding does not read around it
  const nullFirst = bench(["{ name: sb1, source: b }"]).replace("agents:\n", "agents:\n  -\n");
  assert.deepEqual(only(check(nullFirst, MODEL)), []);
  // where quick-uvm would refuse the MOVED bench (a parameterized first agent)
  // the repair is not offered: no code for the quick fix, `blocked` for the texts
  const params = bench(["{ name: sb1, source: b }"]).replace(
    "  - name: a\n", "  - name: a\n    parameters: [ { name: W, default: 8 } ]\n");
  const [blocked] = only(check(params, MODEL));
  assert.equal(blocked.params.blocked, 1);
  assert.equal(blocked.code, undefined);
  assert.equal(blocked.severity, "error");
  // a VIP agent as the first one: reported (its item is another package's)
  const vipFirst = `dut: { name: soc_top, clock: clk, reset: '' }
layout: packaged
agents:
  - { name: io, from_vip: vip/io.qvip }
  - name: b
    interface: b_if
    sequence_item: b_item
    ports: { outputs: [ { name: dout, width: 16 } ] }
analysis:
  scoreboards:
    - { name: sb1, source: b }
`;
  assert.deepEqual(only(check(vipFirst, MODEL)).map((x) => [x.params.agent, x.params.first]), [["b", "io"]]);
});

// ---- two agents that name one interface / one sequence item (QuickUVM#138)
test("agent-name-shared: on the later agent's own key, with the repair in the code", () => {
  const text = `dut: { name: soc_top, clock: clk, reset: '' }
agents:
  - name: a
    interface: bus_if
    sequence_item: bus_item
    ports: { inputs: [ { name: din, width: 8 } ] }
  - name: b
    interface: bus_if
    sequence_item: bus_item
    ports: { outputs: [ { name: dout, width: 16 } ] }
`;
  const only = (r) => r.findings.filter((f) => f.kind === "agent-name-shared");
  const r = check(text, MODEL);
  assert.deepEqual(only(r).map((f) => [f.severity, f.params, f.code]), [
    ["error", { agent: "b", field: "interface", name: "bus_if", otherAgent: "a", repair: "b" }, "quickuvm.agent-name-shared:b"],
    ["error", { agent: "b", field: "sequence_item", name: "bus_item", otherAgent: "a", repair: "b" }, "quickuvm.agent-name-shared:b"],
  ]);
  // each on the LATER agent's value of that key
  const [iface, item] = only(r);
  assert.equal(text.slice(...iface.span), "bus_if");
  assert.equal(text.slice(...item.span), "bus_item");
  assert.ok(iface.span[0] > text.indexOf("- name: b"));
  // distinct names, a merge key, junk: nothing, and no throw
  assert.deepEqual(only(check(text.replace("interface: bus_if\n    sequence_item: bus_item\n    ports: { outputs", "interface: b_if\n    sequence_item: b_item\n    ports: { outputs"), MODEL)), []);
  assert.deepEqual(only(check(`x: &p { active: false }\n${text}`.replace("  - name: b\n", "  - <<: *p\n    name: b\n"), MODEL)), []);
  for (const junk of [
    text.replace("interface: bus_if\n    sequence_item: bus_item\n    ports: { outputs", "interface: 7\n    sequence_item: [ x ]\n    ports: { outputs"),
    text.replace("  - name: b\n", "  -\n  - name: b\n"), `${text}  - name: c\n    interface: { x: 1`,
    `${text}tests: 5\nvirtual_sequences: x\nprobes:\n  -\n`, text.replace("ports: { inputs", "sequences: 5\n    ports: { inputs"),
  ]) {
    assert.doesNotThrow(() => check(junk, MODEL), junk);
  }
  // with a null entry in between the span is still the right agent's
  const gap = check(text.replace("  - name: b\n", "  -\n  - name: b\n"), MODEL);
  assert.equal(gap.text.slice(...only(gap)[0].span), "bus_if");
  assert.ok(only(gap)[0].span[0] > gap.text.indexOf("- name: b"));
  // an agent entry that is an alias has no key of its own: the span is the entry
  const aliased = check("defs:\n  e: &e { name: b, interface: bus_if }\nagents:\n  - { name: a, interface: bus_if }\n  - *e\n", MODEL);
  assert.equal(only(aliased).length, 1);
  assert.equal(aliased.text.slice(...only(aliased)[0].span), "*e");
});

test("agent-name-shared: the repair names the agent that CAN be renamed, or nobody", () => {
  const bench = (...rows) => `dut: { name: soc_top, clock: clk, reset: '' }\nagents:\n${rows
    .map(([n, i, s], k) => `  - name: ${n}\n    interface: ${i}\n    sequence_item: ${s}\n    ports: { inputs: [ { name: p${k} } ] }\n`).join("")}`;
  const only = (text) => check(text, MODEL).findings.filter((f) => f.kind === "agent-name-shared");
  // an entry copied ABOVE the original: the later agent already has the
  // conventional names, so it is the EARLIER one that the repair renames
  const above = only(bench(["b", "a_if", "a_seq_item"], ["a", "a_if", "a_seq_item"]));
  assert.deepEqual(above.map((f) => [f.params.agent, f.params.otherAgent, f.params.repair, f.params.blocked, f.code]), [
    ["a", "b", "b", undefined, "quickuvm.agent-name-shared:b"],
    ["a", "b", "b", undefined, "quickuvm.agent-name-shared:b"],
  ]);
  // neither can be: b_if is c's, a_if is d's — no repair, no code
  const stuck = only(bench(["a", "x_if", "a_item"], ["b", "x_if", "b_item"], ["c", "b_if", "c_item"], ["d", "a_if", "d_item"]));
  assert.deepEqual(stuck.map((f) => [f.params.agent, f.params.repair, f.params.blocked, f.code]), [["b", undefined, 1, undefined]]);
  // the later one is stuck, the earlier is not
  const earlier = only(bench(["a", "x_if", "a_item"], ["b", "x_if", "b_item"], ["c", "b_if", "c_item"]));
  assert.deepEqual(earlier.map((f) => [f.params.repair, f.code]), [["a", "quickuvm.agent-name-shared:a"]]);
});

test("agent-name-shared: letter case — an error where the file system ignores it, a warning elsewhere", () => {
  const text = `dut: { name: soc_top, clock: clk, reset: '' }
agents:
  - name: a
    interface: Bus_if
    sequence_item: a_item
    ports: { inputs: [ { name: din, width: 8 } ] }
  - name: b
    interface: bus_if
    sequence_item: b_item
    ports: { outputs: [ { name: dout, width: 16 } ] }
`;
  const only = (r) => r.findings.filter((f) => f.kind === "agent-name-shared");
  const [here] = only(check(text, MODEL));
  assert.equal(here.severity, "warning");
  assert.deepEqual(here.params, { agent: "b", field: "interface", name: "bus_if", otherAgent: "a", otherName: "Bus_if", caseOnly: 1, repair: "b" });
  assert.equal(here.code, "quickuvm.agent-name-shared:b");
  const [windows] = only(check(text, MODEL, { caseInsensitiveFs: true }));
  assert.equal(windows.severity, "error");
  // an exact share is an error on every platform
  assert.equal(only(check(text.replace("Bus_if", "bus_if"), MODEL))[0].severity, "error");
  // the agents' own names: reported on the name, with no repair to offer
  const names = text.replace("interface: Bus_if", "interface: a_if").replace("interface: bus_if", "interface: b_if").replace("- name: b\n", "- name: A\n");
  const r = check(names, MODEL, { caseInsensitiveFs: true });
  const byName = only(r).filter((f) => f.params.field === "name");
  assert.deepEqual(byName.map((f) => [f.severity, f.params.agent, f.params.otherAgent, f.params.blocked, f.code]), [["error", "A", "a", 1, undefined]]);
  assert.equal(r.text.slice(...byName[0].span), "A");
});

test("boundary-clock-undriven: a composition's own agents over blocks that are all clocked", () => {
  // quick-uvm 1.3.0 puts their interfaces on a `clk` it declares only when a
  // block is combinational (simulated: the net stays z, the test never ends)
  const top = (agents = true, subs = ["p1", "c1"]) => `dut: { name: sys, clock: clk, reset: '', combinational: true }
layout: packaged
${agents ? `agents:
  - name: cmd
    interface: cmd_if
    sequence_item: cmd_item
    ports: { inputs: [ { name: x, width: 8 } ] }
  - name: rsp
    interface: rsp_if
    sequence_item: rsp_item
    ports: { outputs: [ { name: y, width: 8 } ] }
` : ""}subenvs:
${subs.map((s) => `  - { name: ${s}, config: ${s}.quickuvm.yaml }`).join("\n")}
`;
  const clocked = { dut: { name: "blk", clock: "clk", reset: "rst_n" }, agents: [{ name: "a" }] };
  const comb = { dut: { name: "blk", clock: "clk", reset: "", combinational: true }, agents: [{ name: "a" }] };
  const only = (r) => r.findings.filter((f) => f.kind === "boundary-clock-undriven");
  const bad = check(top(), undefined, { blocks: { p1: clocked, c1: clocked } });
  const [f] = only(bad);
  assert.equal(only(bad).length, 1, "one finding for the bench, not one per agent");
  assert.equal(f.severity, "error");
  assert.deepEqual(f.params, { agents: "cmd, rsp", blocks: "p1, c1" });
  assert.equal(f.code, undefined, "no repair inside the YAML");
  assert.equal(bad.text.slice(...f.span), "cmd");

  const silent = (text, blocks, why) => assert.equal(only(check(text, undefined, blocks === undefined ? {} : { blocks })).length, 0, why);
  // one combinational block brings the shared `clk` (compiled: declared and driven)
  silent(top(), { p1: clocked, c1: comb }, "a combinational block");
  silent(top(), { p1: comb, c1: comb }, "no clocked block");
  // YAML 1.1: `combinational: yes` is true to the generator
  silent(top(), { p1: clocked, c1: { dut: { name: "blk", combinational: "yes" } } }, "combinational: yes");
  // a top without agents has no interface on that net
  silent(top(false), { p1: clocked, c1: clocked }, "a pure composition");
  // a block that was not read, or is itself a composition: nothing is claimed
  silent(top(), { p1: clocked }, "an unread block");
  silent(top(), { p1: clocked, c1: null }, "an unreadable block");
  silent(top(), { p1: clocked, c1: { ...clocked, subenvs: [{ name: "x" }, { name: "y" }] } }, "a nested composition");
  silent(top(), undefined, "the host gave no blocks");
  // one block is no composition the generator takes
  silent(top(true, ["p1"]), { p1: clocked }, "one block");
  // a half-typed file does not throw
  for (const junk of ["subenvs: 5\nagents: 5\n", "subenvs:\n  -\n  -\nagents:\n  -\n", "subenvs: [ { name: 7 }, { name: p1 } ]\nagents: [ { name: a } ]\n"]) {
    assert.doesNotThrow(() => check(junk, undefined, { blocks: { p1: clocked, 7: clocked } }), junk);
  }
});

test("boundary-clock-undriven: reported on the generators before the fix only (quick-uvm < 1.4.0)", () => {
  const top = `dut: { name: sys, clock: clk, reset: '', combinational: true }
layout: packaged
agents:
  - name: cmd
    interface: cmd_if
    sequence_item: cmd_item
    ports: { inputs: [ { name: x, width: 8 } ] }
subenvs:
  - { name: p1, config: p1.quickuvm.yaml }
  - { name: c1, config: c1.quickuvm.yaml }
`;
  const clocked = { dut: { name: "blk", clock: "clk", reset: "rst_n" }, agents: [{ name: "a" }] };
  const count = () =>
    check(top, undefined, { blocks: { p1: clocked, c1: clocked } }).findings.filter(
      (f) => f.kind === "boundary-clock-undriven"
    ).length;
  try {
    // unknown is the oldest: the error is shown until the generator says it is fixed
    assert.equal(count(), 1);
    setGeneratorVersion("1.3.0");
    assert.equal(count(), 1);
    // 1.4.0 declares and drives the net (QuickUVM#140): a false error there
    setGeneratorVersion("1.4.0");
    assert.equal(count(), 0);
    setGeneratorVersion("2.0.0");
    assert.equal(count(), 0);
  } finally {
    setGeneratorVersion(null);
  }
});

test("composition-refused: what quick-uvm >= 1.4.0 refuses on a composition's top, wherever it came from", () => {
  const top = (extra = "", agents = true) => `dut: { name: sys, clock: clk, reset: '', combinational: true }
layout: packaged
tests: [ { name: t1 } ]
${extra}${agents ? `agents:
  - name: cmd
    interface: cmd_if
    sequence_item: cmd_item
    active: false
    ports: { inputs: [ { name: x, width: 8 } ] }
` : ""}subenvs:
  - { name: p1, config: p1.quickuvm.yaml }
  - { name: c1, config: c1.quickuvm.yaml }
`;
  const ps = { dut: { name: "blk", clock: "clk", reset: "rst_n" }, clock: { period: 4000, unit: "ps" }, agents: [{ name: "a" }] };
  const refused = (r) => r.findings.filter((f) => f.kind === "composition-refused").map((f) => [f.params.what, f.params.names]);
  try {
    setGeneratorVersion("1.4.0");
    // a passivated agent (no wall sees it): the tests have nothing to start
    const idle = check(top("auto_virtual_sequences: false\n"));
    assert.deepEqual(refused(idle), [["idle", "t1"]]);
    assert.equal(idle.text.slice(...idle.findings.find((f) => f.kind === "composition-refused").span), "false");
    // a block's own virtual sequence taken by the top's
    const vs = top("virtual_sequences:\n  - { name: vseq, body: [ { agent: cmd, sequence: cmd_seq } ] }\n");
    assert.deepEqual(refused(check(vs, undefined, { blocks: { p1: { ...ps, virtual_sequences: [{ name: "vseq" }] }, c1: ps } })), [
      ["vseq-name", "vseq"],
      ["clock-unit", "ns, ps"],
    ]);
    assert.deepEqual(refused(check(vs, undefined, { blocks: { p1: { ...ps, clock: { period: 10, unit: "ns" } }, c1: { ...ps, clock: { period: 10, unit: "ns" } } } })), []);
    // a half-typed file does not throw
    for (const junk of ["subenvs: 5\nauto_virtual_sequences: false\n", "subenvs:\n  -\nvirtual_sequences:\n  -\n  - { name: 7 }\n", "subenvs: [ {name: p1} ]\nagents: 5\ntests: 5\n"]) {
      assert.doesNotThrow(() => check(junk, undefined, { blocks: { p1: ps } }), junk);
    }
    // older generators: these are not refusals there (the walls of the left-out
    // things stand instead), and nothing is reported
    setGeneratorVersion("1.3.0");
    assert.deepEqual(refused(check(top("auto_virtual_sequences: false\n"))), []);
    assert.deepEqual(refused(check(vs, undefined, { blocks: { p1: ps, c1: ps } })), []);
  } finally {
    setGeneratorVersion(null);
  }
});

test("replicas-packaged: a replicated agent where the env is packaged — this bench's layout, or a parent's composition", () => {
  const bench = (layout, extra = "") => `dut: { name: d, clock: clk, reset: '' }
${layout}tests: [ { name: t1 } ]
agents:
  - name: cmd
    interface: cmd_if
    sequence_item: cmd_item
${extra}    ports: { inputs: [ { name: x, width: 8 } ] }
`;
  const found = (r) => r.findings.filter((f) => f.kind === "replicas-packaged");
  const packaged = check(bench("layout: packaged\n", "    replicas: 2\n"));
  assert.deepEqual(found(packaged).map((f) => [f.severity, f.params.agent, f.params.where]), [["error", "cmd", "packaged"]]);
  assert.equal(packaged.text.slice(...found(packaged)[0].span), "2");
  assert.deepEqual(found(check(bench("", "    replicas: 2\n"))), [], "flat: legal");
  assert.deepEqual(found(check(bench("layout: packaged\nkind: vip\n", "    replicas: 2\n"))), [], "a VIP: legal");
  assert.deepEqual(found(check(bench("layout: packaged\n", "    replicas: 1\n"))), []);
  // a flat block another bench composes: every composed block is an env package
  const composed = check(bench("", "    instances: [ { name: c0 }, { name: c1 } ]\n"), undefined, { composedChild: true });
  assert.deepEqual(found(composed).map((f) => [f.params.agent, f.params.where]), [["cmd", "composed"]]);
  assert.match(composed.text.slice(...found(composed)[0].span), /c0/);
  // junk does not throw
  for (const junk of ["layout: packaged\nagents: 5\n", "layout: packaged\nagents:\n  -\n  - { replicas: 2 }\n"]) {
    assert.doesNotThrow(() => check(junk, undefined, { composedChild: true }), junk);
  }
});

console.log(`\ntest-configcheck: ${passed} tests passed.`);
