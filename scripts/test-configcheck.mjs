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
// 1.1.0 wired the DUT's reset to `<first agent>_if_inst.<reset>` unless the
// single-reset mapping was `external: true` or an agent declared the port — and
// validated none of it (exit 0). From 1.2.0 (QuickUVM#119; re-probed on 1.4.0,
// Dec 2026) an UNSET `external` is the top-driven reset when no
// agent declares the port, and an explicit `external: false` there is refused:
// the finding speaks for the explicit `false`, for a `reset_port`, and for a
// port the DUT does not have.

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

test("reset-undriven: an explicit `external: false` nobody backs is an error with a fix; left unset it is the top's", () => {
  const FALSE = "reset: { external: false }\n";
  const r = check(`dut: { name: buf, clock: clk, reset: rst_n }\n${FALSE}${AGENT}`, RST_MODEL);
  const f = undriven(r);
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "error", "quick-uvm refuses the configuration");
  assert.deepEqual(f[0].params, { port: "rst_n", repair: "external" });
  assert.equal(f[0].code, `${RESET_CODE}:external:rst_n`, "the quick-fix reads repair + port from the code");
  // the span is the `dut.reset` VALUE — where the Problems entry lands
  assert.equal(r.text.slice(f[0].span[0], f[0].span[1]), "rst_n");
  // a YAML-internal rule: the same without a model; with no agent yet the
  // generator does not refuse it (`undriven_reset` needs agents), nor does this
  assert.equal(undriven(check(`dut: { name: buf, reset: rst_n }\n${FALSE}${AGENT}`, undefined)).length, 1);
  assert.equal(undriven(check(`dut: { name: buf, reset: rst_n }\n${FALSE}`, RST_MODEL)).length, 0);
  // `no` is false to the generator's YAML 1.1 loader
  assert.equal(undriven(check(`dut: { name: buf, reset: rst_n }\nreset: { external: no }\n${AGENT}`, RST_MODEL)).length, 1);
  // UNSET — the old Architect shape, a polarity alone: the generator drives it
  // from the top (the bench is the `external: true` one). A bare `reset:` and
  // `external: null` are silent too: quick-uvm refuses them itself (value errors)
  for (const reset of ["", "reset: { active_low: false }\n", "reset:\n", "reset: { external: null }\n"]) {
    assert.deepEqual(undriven(check(`dut: { name: buf, clock: clk, reset: rst_n }\n${reset}${AGENT}`, RST_MODEL)), [], reset);
    assert.deepEqual(undriven(check(`dut: { name: buf, clock: clk, reset: rst_n }\n${reset}${AGENT}`, undefined)), [], `${reset} (no model)`);
  }
  assert.deepEqual(undrivenReset({ dut: { name: "buf", reset: "rst_n" }, agents: [{ name: "a" }] }), {
    port: "rst_n",
    repair: "external",
    topDriven: true,
  });
});

test("reset-undriven: the three driven shapes are clean", () => {
  // 1. the testbench top drives it — what setDut writes now
  assert.deepEqual(
    kinds(check(`dut: { name: buf, clock: clk, reset: rst_n }\nreset: { external: true }\n${AGENT}`, RST_MODEL)),
    []
  );
  // 2. an agent declares the port, on a side it can drive (`outputs` is a finding)
  for (const side of ["inputs", "inouts"]) {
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
  // quick-uvm defaults the key to rst_n: refused with `external: false`, the
  // top's reset when unset
  const absent = check(`dut: { name: buf, clock: clk }\nreset: { external: false }\n${AGENT}`, RST_MODEL);
  assert.deepEqual(undriven(absent).map((f) => f.params.port), ["rst_n"]);
  assert.ok(undriven(absent)[0].span, "no dut.reset node: the span falls back to dut.name");
  assert.deepEqual(undriven(check(`dut: { name: buf, clock: clk }\n${AGENT}`, RST_MODEL)), []);
});

test("reset-undriven (review): a port the model's DUT does not have is STILL reported, with the other repair", () => {
  // The generated top connects the DUT's `.rst_n(...)`, a port the DUT does not
  // have: it does not elaborate — with the reset driven from the top (unset or
  // `external: false`) as with 1.1.0's dangling reference. `external: true`
  // cannot repair a pin that is not there: the repair is `dut.reset: ''`.
  for (const text of [
    `dut: { name: soc_top, clock: clk }\n${AGENT}`, // key absent -> rst_n
    `dut: { name: soc_top, reset: rst_n }\n${AGENT}`,
    `dut: { name: soc_top, reset: rst_n }\nreset: { external: false }\n${AGENT}`,
    // (review) the shape Architect writes: the RTL's reset renamed after "Set as DUT"
    `dut: { name: soc_top, reset: rst_n }\nreset: { external: true }\n${AGENT}`,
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
  // `external: true` next to it, so that repair would trade one error for
  // another — and refuses this file itself ("driven by nobody", 1.4.0)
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

test("reset-undriven: a plain reset mapping under a clock LIST (docs/08 R24's old hazard) is the top's reset", () => {
  // quick-uvm 1.1.0's multi-domain path read only a reset list or
  // `external: true`: with the plain mapping it generated no reset at all,
  // exit 0. 1.4.0 generates it (re-probed: the bench is the `external: true`
  // one), so it is reported no more
  const cfg = {
    dut: { name: "bridge", clock: "clk", reset: "rst_n" },
    clock: [{ name: "clk" }, { name: "fast_clk" }],
    agents: [{ name: "a", clock: "fast_clk", ports: { inputs: [{ name: "req", width: 1 }] } }],
  };
  assert.deepEqual(undrivenReset(cfg), { port: "rst_n", repair: "external", topDriven: true });
  assert.deepEqual(undrivenReset({ ...cfg, reset: { external: true } }), { port: "rst_n", repair: "external", topDriven: true });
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
    { port: "rst_n", repair: "external", topDriven: true }
  );
  // (review) `external: yes` is a boolean to the generator's YAML 1.1 loader
  assert.deepEqual(
    undrivenReset({ dut: { name: "buf", reset: "rst_n" }, reset: { external: "yes" }, agents: [{ name: "a" }] }),
    { port: "rst_n", repair: "external", topDriven: true }
  );
  assert.equal(undrivenReset({ dut: { name: "buf", reset: "rst_n" }, reset: null, agents: [{ name: "a" }] })?.port, "rst_n");
  // a subsystem top instantiates its leaves' DUTs, never its own: silent, pure
  // or hybrid (the generator neither infers nor refuses there)
  assert.equal(
    undrivenReset({ dut: { name: "sys", reset: "rst_n" }, subenvs: [{ name: "u_a", config: "a.yaml" }] }),
    null
  );
  for (const reset of [undefined, { external: false }]) {
    assert.equal(
      undrivenReset({
        dut: { name: "sys", reset: "rst_n" },
        reset,
        subenvs: [{ name: "u_a", config: "a.yaml" }],
        agents: [{ name: "edge", ports: { inputs: [{ name: "z" }] } }],
      }),
      null
    );
  }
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

// ---- a constraint with its own closing semicolon: no finding (quick-uvm ends
// the statement itself since 1.6.0, QuickUVM#131) — and the shapes of a file
// being typed, which `checkConfig` must walk without throwing
test("a constraint that ends with `;` is no finding; a file being typed never throws", () => {
  const cfg = (inputs, extra = "") => `dut: { name: soc_top, reset: '' }
agents:
  - name: a
    interface: a_if
    sequence_item: a_item
${extra}    ports:
      inputs: [ ${inputs} ]
      outputs: [ { name: dout, width: 16, randomize: false } ]
`;
  const errors = (r) => r.findings.filter((f) => f.severity === "error");
  // nothing of ANY severity that the same bench without the constraint does not have
  const kinds = (r) => r.findings.map((f) => f.kind).sort();
  const plain = kinds(check(cfg("{ name: din, width: 8 }"), MODEL));
  const aboutIt = (r) => kinds(r).filter((k) => !plain.includes(k));
  for (const legal of [
    cfg("{ name: din, width: 8, constraint: 'din != 0' }"),
    cfg("{ name: din, width: 8, constraint: 'din != 0;' }"),
    cfg("{ name: din, width: 8, constraint: 'din != 0; ' }"),
    cfg("{ name: din, width: 8, constraint: 'din != 0; din != 3' }"),
    cfg("{ name: din, width: 8, constraint: 'din != 0; // was: din != 3;' }"),
    cfg("{ name: din, width: 8, constraint: 'din != 0; /* why */' }"),
    cfg("{ name: din, width: 8, constraint: 'if (din > 2) { din != 5; };' }"),
    cfg("{ name: din, width: 8 }", "    constraints: [ 'din != 0;', 'din < 200', 'din != 7;' ]\n"),
    cfg("{ name: din, width: 8 }", "    constraints:\n      - |\n        din != 0\n        // din != 3;\n"),
  ]) {
    assert.deepEqual(errors(check(legal, MODEL)), [], legal);
    assert.deepEqual(aboutIt(check(legal, MODEL)), [], legal);
  }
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

// ---- the only scoreboard on an agent that is not the first: no finding (quick-uvm
// types it with its source agent's item since 1.6.0, QuickUVM#137)
test("a sole scoreboard on the second agent is no finding; junk scoreboard entries never throw", () => {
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
  const errors = (r) => r.findings.filter((f) => f.severity === "error");
  for (const sbs of [["{ name: sb1, source: b }"], ["{ source: b }"], ["{ name: sb1, source: a }"]]) {
    assert.deepEqual(errors(check(bench(sbs), MODEL)), [], sbs[0]);
    // ... of any severity about the scoreboards
    const r = check(bench(sbs), MODEL);
    assert.deepEqual(r.findings.filter((f) => /^sb-/.test(f.kind)), [], sbs[0]);
  }
  // junk, with and without a syntax error: no throw
  for (const junk of [
    bench(["5"]), bench([""]), bench(["{ source: }"]), bench(["{ name: sb1, source: b"]),
    "agents: 5\nanalysis:\n  scoreboards:\n    - { source: b }\n",
    // a `source` that is not a string (it threw in the cross-block test, and
    // took every finding of the file with it)
    bench(["{ source: 7 }"]), bench(["{ source: [ b ] }"]), bench(["{ source: { b: 1 } }"]),
    bench(["{ name: sb1, source: a, monitor: 7 }"]),
    bench(["{ name: sb1, source: b }"]).replace("agents:\n", "agents:\n  -\n"),
  ]) {
    assert.doesNotThrow(() => check(junk, MODEL), junk);
  }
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

test("agent-name-shared: letter case — an error on every platform (quick-uvm refuses it since 1.6.0)", () => {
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
  assert.equal(here.severity, "error");
  assert.deepEqual(here.params, { agent: "b", field: "interface", name: "bus_if", otherAgent: "a", otherName: "Bus_if", caseOnly: 1, repair: "b" });
  assert.equal(here.code, "quickuvm.agent-name-shared:b");
  // an exact share is an error too
  assert.equal(only(check(text.replace("Bus_if", "bus_if"), MODEL))[0].severity, "error");
  // the agents' own names: reported on the name, with no repair to offer
  const names = text.replace("interface: Bus_if", "interface: a_if").replace("interface: bus_if", "interface: b_if").replace("- name: b\n", "- name: A\n");
  const r = check(names, MODEL);
  const byName = only(r).filter((f) => f.params.field === "name");
  assert.deepEqual(byName.map((f) => [f.severity, f.params.agent, f.params.otherAgent, f.params.blocked, f.code]), [["error", "A", "a", 1, undefined]]);
  assert.equal(r.text.slice(...byName[0].span), "A");
  // a VIP reference next to a local agent of that name is refused too; two VIP
  // references are not (each VIP's files are its own) — test:e2e scenario 20
  const vip = (n) => `  - { name: ${n}, from_vip: ${n}/x.qvip }\n`;
  const head = "dut: { name: soc_top, clock: clk, reset: '' }\nlayout: packaged\nagents:\n";
  const local = "  - { name: Io, interface: Io_if, sequence_item: Io_item, ports: { inputs: [ { name: din, width: 8 } ] } }\n";
  assert.equal(only(check(head + vip("io") + local, MODEL)).length, 1);
  assert.deepEqual(only(check(head + vip("io") + vip("Io"), MODEL)), []);
});

test("a shift in a constraint is not a YAML merge key: the file is still judged", () => {
  const text = (c) => `dut: { name: soc_top, clock: clk, reset: '' }
agents:
  - { name: a, interface: bus_if, sequence_item: a_item, ports: { inputs: [ { name: din, width: 8, constraint: '${c}' } ] } }
  - { name: b, interface: bus_if, sequence_item: b_item, ports: { outputs: [ { name: dout, width: 16 } ] } }
`;
  const shared = (t) => check(t, MODEL).findings.filter((f) => f.kind === "agent-name-shared").length;
  assert.equal(shared(text("din != 0")), 1);
  assert.equal(shared(text("din << 1 != 0")), 1);
  // a real one is (this parser does not resolve it)
  assert.equal(shared(text("din != 0").replace("- { name: b,", "- { <<: {}, name: b,")), 0);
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
    setGeneratorVersion("1.8.0");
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
    // unknown, older than the minimum, or the minimum: the same answer
    for (const ver of [null, "1.3.0", "1.4.0", "1.5.0", "1.6.0", "1.7.0", "1.8.0", "1.9.0", "1.10.0"]) {
      setGeneratorVersion(ver);
      assert.deepEqual(refused(check(top("auto_virtual_sequences: false\n"))), [["idle", "t1"]], String(ver));
    }
  } finally {
    setGeneratorVersion(null);
  }
});

test("composition-refused (quick-uvm 1.8.0, QuickUVM#145): a boundary agent's port named like the reset its interface takes", () => {
  // the eight shapes probed on 1.8.0 (scenario 21 asks the generator again)
  const top = (port, block) => `dut: { name: top, clock: clk, combinational: true, reset: '' }
layout: packaged
tests: [ { name: t } ]
subenvs:
  - { name: p1, config: p.yaml }
  - { name: c1, config: c.yaml }
agents:
  - { name: h, interface: h_if, sequence_item: h_item${block ? `, block: ${block}` : ""}, ports: { inputs: [ { name: x, width: 8 }, { name: ${port} } ] } }
`;
  const blk = (dut, reset) => ({ dut, ...(reset ? { reset } : {}), agents: [{ name: "a" }] });
  const kinds = {
    clk: blk({ name: "b", clock: "clk", reset: "rst_n" }, { external: true }),
    arst: blk({ name: "b", clock: "clk", reset: "arst_n" }, { external: true }),
    inferred: blk({ name: "b", clock: "clk", reset: "rst_n" }),
    list: blk({ name: "b", clock: "clk", reset: "" }, [{ name: "lr_n", clock: "clk" }]),
    norst: blk({ name: "b", clock: "clk", reset: "" }),
    comb: blk({ name: "b", combinational: true, reset: "" }),
    agentReset: { ...blk({ name: "b", clock: "clk", reset: "rst_n" }, { external: false }), agents: [{ name: "a", ports: { inputs: [{ name: "rst_n" }] } }] },
  };
  const found = (port, kind, block, blocks = { p1: kinds[kind], c1: kinds[kind] }) => {
    const r = check(top(port, block), undefined, { blocks });
    return r.findings
      .filter((f) => f.kind === "composition-refused")
      .map((f) => [f.params.names, f.params.port, f.params.block, r.text.slice(...f.span)]);
  };
  // refused by 1.8.0
  assert.deepEqual(found("rst_n", "clk"), [["h", "rst_n", "", "rst_n"]]);
  assert.deepEqual(found("rst_n", "inferred"), [["h", "rst_n", "", "rst_n"]]);
  assert.deepEqual(found("rst_n", "list"), [["h", "rst_n", "", "rst_n"]]);
  assert.deepEqual(found("rst_n", "clk", "p1"), [["h", "rst_n", "p1", "rst_n"]]);
  assert.deepEqual(found("arst_n", "arst", "p1"), [["h", "arst_n", "p1", "arst_n"]]);
  assert.deepEqual(found("lr_n", "list", "p1"), [["h", "lr_n", "p1", "lr_n"]]);
  // one block with a reset is something to wait for
  assert.equal(found("rst_n", "clk", undefined, { p1: kinds.clk, c1: kinds.comb }).length, 1);
  // accepted by 1.8.0: nothing to wait for, or another reset's name
  assert.deepEqual(found("rst_n", "comb"), []);
  assert.deepEqual(found("rst_n", "norst"), []);
  assert.deepEqual(found("rst_n", "agentReset"), []);
  assert.deepEqual(found("rst_ni", "clk"), []);
  assert.deepEqual(found("arst_n", "arst"), []);
  assert.deepEqual(found("rst_n", "arst", "p1"), []);
  // blocks not read, or nested: nothing is claimed
  assert.deepEqual(found("rst_n", "clk", undefined, {}), []);
  assert.deepEqual(found("rst_n", "clk", "p1", { c1: kinds.clk }), []);
  assert.deepEqual(found("rst_n", "clk", undefined, { p1: { subenvs: [{ name: "x" }] }, c1: kinds.comb }), []);
  // ...but a known block with a reset is enough
  assert.equal(found("rst_n", "clk", undefined, { p1: kinds.clk }).length, 1);
  // a VIP reference is the VIP's; a block that is no subenv is refused on its own
  const vip = top("rst_n").replace("  - { name: h,", "  - { name: v, from_vip: v.qvip }\n  - { name: h,");
  assert.equal(check(vip, undefined, { blocks: { p1: kinds.clk, c1: kinds.clk } }).findings.filter((f) => f.kind === "composition-refused").length, 1);
  assert.deepEqual(found("rst_n", "clk", "zz"), []);
  // a flat bench: no boundary agents
  assert.equal(check(top("rst_n").replace(/subenvs:[\s\S]*?agents:/, "agents:"), undefined, { blocks: { p1: kinds.clk } })
    .findings.filter((f) => f.kind === "composition-refused").length, 0);
  // (review) refused by 1.8.0 for another reason first: no finding with the wrong cause
  const twoResets = blk({ name: "b", clock: "clk", reset: "" }, [{ name: "r1_n", clock: "clk" }, { name: "r2_n", clock: "clk" }]);
  assert.deepEqual(found("rst_n", "clk", undefined, { p1: twoResets, c1: twoResets }), [], "a block with two resets");
  assert.deepEqual(found("r1_n", "clk", "p1", { p1: twoResets, c1: kinds.comb }), [], "a block with two resets, named by `block:`");
  const nullReset = blk({ name: "b", clock: "clk", reset: null }, { external: true });
  assert.deepEqual(found("rst_n", "clk", undefined, { p1: nullReset, c1: nullReset }), [], "a null `dut.reset`");
  const nullFirst = blk({ name: "b", clock: "clk", reset: "" }, [null, { name: "lr_n", clock: "clk" }]);
  assert.deepEqual(found("lr_n", "clk", "p1", { p1: nullFirst, c1: kinds.comb }), [], "a reset list whose first entry is null");
  const twice = top("rst_n").replace("  - { name: h,", "  - { name: h, interface: g_if, sequence_item: g_item, ports: { inputs: [ { name: rst_n } ] } }\n  - { name: h,");
  assert.equal(check(twice, undefined, { blocks: { p1: kinds.clk, c1: kinds.clk } }).findings.filter((f) => f.kind === "composition-refused").length, 0, "agents of one name");
  const emptyBlock = top("rst_n").replace("  - { name: h,", "  - { name: e, block: '', ports: { inputs: [ { name: y } ] } }\n  - { name: h,");
  assert.equal(check(emptyBlock, undefined, { blocks: { p1: kinds.clk, c1: kinds.clk } }).findings.filter((f) => f.kind === "composition-refused").length, 0, "`block: ''`");
  // a half-typed file does not throw
  for (const junk of [
    top("rst_n").replace("{ name: x, width: 8 }, { name: rst_n }", "5"),
    top("rst_n").replace("block: p1", "block: 7"),
    top("rst_n", "p1").replace("block: p1", "block: [p1]"),
    top("rst_n").replace("ports: {", "ports: { outputs: 5,"),
  ]) {
    assert.doesNotThrow(() => check(junk, undefined, { blocks: { p1: kinds.clk, c1: { reset: 5, dut: 5 } } }), junk);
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

test("probes and a composition (quick-uvm 1.10.0 to 1.13.0): an error on the top, a warning on the block", () => {
  const top = "layout: packaged\ndut: { name: t, combinational: true, reset: '' }\nsubenvs:\n  - { name: u_p, config: p.yaml }\n  - { name: u_q, config: q.yaml }\n";
  const block = "dut: { name: p, clock: clk, reset: '' }\nagents: [ { name: a, interface: a_if, sequence_item: a_it, ports: { inputs: [ { name: i } ] } } ]\n";
  const P = "probes: [ { name: st, path: u.st }, { name: cnt, path: u.cnt, coverage: true } ]\n";
  const blocks = { u_p: parseDocument(block + P).toJS(), u_q: parseDocument(block + "probes: []\n").toJS() };
  const on = (r, kind) => r.findings.filter((f) => f.kind === kind);
  const bad = check(top, undefined, { blocks });
  assert.deepEqual(on(bad, "composition-refused").map((f) => [f.severity, f.params.what, f.params.block, f.params.names]), [["error", "block-probes", "u_p", "st, cnt"]]);
  assert.equal(bad.text.slice(...on(bad, "composition-refused")[0].span), "p.yaml");
  // silent: no probes, a block nobody read, a bench that composes nothing
  for (const b of [{ u_p: blocks.u_q, u_q: blocks.u_q }, { u_p: null }, undefined]) {
    assert.deepEqual(on(check(top, undefined, { blocks: b }), "composition-refused"), []);
  }
  assert.deepEqual(on(check(block + P, undefined, { blocks }), "composition-refused"), []);
  // the block's own file: a warning, only where another bench composes it
  assert.deepEqual(on(check(block + P, undefined, { composedChild: true }), "probes-composed").map((f) => [f.severity, f.params.probes]), [["warning", "st, cnt"]]);
  assert.deepEqual(on(check(block + P), "probes-composed"), []);
  assert.deepEqual(on(check(block + "probes: []\n", undefined, { composedChild: true }), "probes-composed"), []);
  // 1.14.0 carries the blocks' probes: nothing to say on either file
  const said = () => [
    ...on(check(top, undefined, { blocks }), "composition-refused"),
    ...on(check(block + P, undefined, { composedChild: true }), "probes-composed"),
  ].map((f) => f.kind);
  try {
    for (const [version, want] of [["1.14.0", []], ["2.0.0", []], ["1.13.0", ["composition-refused", "probes-composed"]], ["1.14.0rc1", ["composition-refused", "probes-composed"]]]) {
      setGeneratorVersion(version);
      assert.deepEqual(said(), want, version);
    }
  } finally {
    setGeneratorVersion(null);
  }
  for (const junk of ["probes: 5\n", "probes:\n  -\n", "subenvs:\n  -\nprobes: [ 7 ]\n"]) {
    assert.doesNotThrow(() => check(junk, undefined, { composedChild: true, blocks: { x: { probes: 5 } } }), junk);
  }
});

test("replicas-refused and reset-port-refused (checklist B3.3, C3.6): on the key, no repair, silent when legal", () => {
  const head = "dut: { name: d, clock: clk, reset: rst_n }\nreset: { external: true }\ntests: [ { name: t1 } ]\nagents:\n";
  const ag = (n, extra = "") => `  - { name: ${n}, interface: ${n}_if, sequence_item: ${n}_item${extra}, ports: { inputs: [ { name: x_${n}, width: 8 }, { name: ar_${n}, width: 1 } ] } }\n`;
  const found = (r, kind) => r.findings.filter((f) => f.kind === kind);
  const two = check(head + ag("a", ", replicas: 2") + ag("b"));
  assert.deepEqual(found(two, "replicas-refused").map((f) => [f.severity, f.params.agent, f.params.why, f.code]), [["error", "a", "not-sole", undefined]]);
  assert.equal(two.text.slice(...found(two, "replicas-refused")[0].span), "2");
  assert.deepEqual(found(check(head + ag("a", ", replicas: 2")), "replicas-refused"), [], "alone: legal");
  // a packaged bench keeps its own finding, not two
  const pk = check("layout: packaged\n" + head + ag("a", ", replicas: 2") + ag("b"));
  assert.equal(found(pk, "replicas-refused").length, 0);
  assert.equal(found(pk, "replicas-packaged").length, 1);
  const port = check(head + ag("a", ", reset_port: ar_a"));
  assert.deepEqual(found(port, "reset-port-refused").map((f) => [f.params.agent, f.params.why]), [["a", "external"]]);
  assert.equal(port.text.slice(...found(port, "reset-port-refused")[0].span), "ar_a");
  assert.deepEqual(found(check(head.replace("reset: { external: true }\n", "") + ag("a", ", reset_port: ar_a")), "reset-port-refused"), []);
  // (review) a nameless replicated agent: the generator refuses the name first, no finding on line 1
  assert.deepEqual(found(check(head + "  - { replicas: 3 }\n" + ag("b")), "replicas-refused"), []);
  // the finding sits on the replicated agent's own key, whatever its place
  const second = check(head + ag("b") + ag("a", ", replicas: 2"));
  assert.deepEqual(found(second, "replicas-refused").map((f) => f.params.agent), ["a"]);
  assert.equal(second.text.slice(...found(second, "replicas-refused")[0].span), "2");
  for (const junk of [head + "  -\n  - { replicas: 2 }\n", head + "  - { name: a, reset_port: 7, ports: 5 }\n", "agents: 5\nreset: 5\n"]) {
    assert.doesNotThrow(() => check(junk), junk);
  }
});

test("analysis-not-mapping: what quick-uvm refuses under analysis: (probed on 1.4.0), on the value, no repair", () => {
  const bench = (tail) => `dut: { name: d, clock: clk, reset: '' }
tests: [ { name: t1, vseq: &n ~ } ]
agents:
  - { name: cmd, interface: cmd_if, sequence_item: cmd_item, ports: { inputs: [ { name: x, width: 8 } ] } }
${tail}`;
  const found = (r) => r.findings.filter((f) => f.kind === "analysis-not-mapping");
  for (const [tail, what, value] of [
    ['analysis: ""\n', "empty-string", '""'],
    ["analysis: []\n", "empty-list", "[]"],
    ["analysis: [cmd]\n", "list", "[cmd]"],
    ["analysis: cmd\n", "string", "cmd"],
    ["analysis: 5\n", "value", "5"],
    ["analysis: no\n", "value", "no"],
    ["analysis: !!str\n", "empty-string", "analysis"],
  ]) {
    const r = check(bench(tail));
    assert.deepEqual(found(r).map((f) => [f.severity, f.params.what, f.code]), [["error", what, undefined]], tail);
    assert.equal(r.text.slice(...found(r)[0].span).trim(), value);
  }
  // a null in any spelling is implicit mode, a mapping is declared mode: legal
  for (const tail of ["", "analysis:\n", "analysis: ~\n", "analysis: &a\n", "analysis: *n\n", "analysis: {}\n", "analysis: { coverage: [cmd] }\n"]) {
    assert.deepEqual(found(check(bench(tail))), [], JSON.stringify(tail));
  }
});

// ------------------------------------------- quick-uvm 1.9.0 (D34, Dec 2026)

const B190 = (rest, head = "dut: { name: d, clock: clk, reset: '' }") => `${head}
agents:
  - { name: a, interface: a_if, sequence_item: a_item, ports: { inputs: [ { name: x, width: 8 } ], outputs: [ { name: y, width: 8 } ] }, sequences: [ { name: burst, count: 4 } ] }
  - { name: b, interface: b_if, sequence_item: b_item, ports: { inputs: [ { name: z, width: 8 } ] } }
${rest}`;
const only = (r, kind) => r.findings.filter((f) => f.kind === kind);

test("latency-needs-monitor: every scoreboard without a monitor, not only a bench's only one", () => {
  const sbs = (list) => check(B190(`analysis:\n  scoreboards: ${list}\n`));
  const found = (list) => only(sbs(list), "latency-needs-monitor");
  const r = sbs("[ { name: s, source: a, max_latency: 5 } ]");
  assert.deepEqual(only(r, "latency-needs-monitor").map((f) => [f.severity, f.params, r.text.slice(...f.span)]), [
    ["error", { sb: "s", named: 1, node: "s" }, "5"],
  ]);
  assert.deepEqual(found("[ { name: s, source: a, monitor: b, max_latency: 5 } ]"), []);
  assert.deepEqual(found("[ { name: s, source: a } ]"), []);
  // with a second scoreboard too (1.8.0 compared a transaction with itself there)
  assert.deepEqual(found("[ { name: u, source: b }, { name: s, source: a, max_latency: 5 } ]").map((f) => f.params.sb), ["s"]);
  // no by-name repair for an unnamed entry, or a name two entries have
  assert.deepEqual(found("[ { source: a, max_latency: 5 } ]").map((f) => [f.params.sb, f.params.named]), [["sbd", 0]]);
  assert.deepEqual(found("[ { name: s, source: a, max_latency: 5 }, { name: s, source: b } ]").map((f) => f.params.named), [0]);
  for (const junk of ["[ ~ ]", "5", "[ { max_latency: x } ]"]) {
    assert.doesNotThrow(() => sbs(junk), junk);
  }
});

test("items-unread: a test's num_items next to a library sequence — the default 100 is let through; a warning in a composed block", () => {
  const found = (tests, opts, more = "") => only(check(B190(`tests: ${tests}\n${more}`), undefined, opts), "items-unread");
  const seq = "[ { name: t1, num_items: 7 }, { name: t2, num_items: 50, sequence: { agent: a, name: burst } } ]";
  const r = check(B190(`tests: ${seq}\n`));
  assert.deepEqual(only(r, "items-unread").map((f) => [f.severity, f.params, r.text.slice(...f.span)]), [
    ["error", { test: "t2", by: "sequence" }, "50"],
  ]);
  assert.deepEqual(found(seq, { composedChild: true }).map((f) => [f.severity, f.params.composed]), [["warning", 1]]);
  assert.deepEqual(found("[ { name: t, num_items: 100, sequence: { agent: a, name: burst } } ]"), []);
  assert.deepEqual(found("[ { name: t, sequence: { agent: a, name: burst } } ]"), []);
  const v = (step) => `virtual_sequences: [ { name: v, body: [ { agent: a, sequence: ${step} } ] } ]\n`;
  assert.deepEqual(found("[ { name: t, num_items: 5, vseq: v } ]", undefined, v("burst")).map((f) => f.params.by), ["vseq"]);
  assert.deepEqual(found("[ { name: t, num_items: 5, vseq: v } ]", undefined, v("a_seq")), []);
  for (const junk of ["5", "[ ~ ]", "[ { num_items: 5, vseq: v } ]"]) {
    assert.doesNotThrow(() => found(junk), junk);
  }
});

test("a quoted 100 is the default count; a count on a nested sequence is refused", () => {
  const lib = (seq, test) => check(`dut: { name: d, clock: clk_i, reset: '' }\nagents:\n  - { name: a, ports: { inputs: [ { name: x } ] }, sequences: [ { name: s1 }, ${seq} ] }\ntests:\n  - ${test}\n`);
  const plain = "{ name: n, kind: nested, steps: [ s1 ] }";
  assert.deepEqual(only(lib(plain, '{ name: t, num_items: "100", sequence: { agent: a, name: s1 } }'), "items-unread"), []);
  assert.equal(only(lib(plain, '{ name: t, num_items: "7", sequence: { agent: a, name: s1 } }'), "items-unread").length, 1);
  const why = (seq) => only(lib(seq, "{ name: t }"), "sequence-unusable").map((f) => f.params.why);
  assert.deepEqual(why("{ name: n, kind: nested, steps: [ s1 ], count: 5 }"), ["nested-count"]);
  assert.deepEqual(why("{ name: n, kind: nested, steps: [ s1 ], count: 100 }"), []);
});

test("port-refused: what a port's direction, or the generated interface, does not allow", () => {
  const found = (side, port) => {
    const r = check(`dut: { name: d, clock: clk_i, reset: '' }\nagents:\n  - { name: a, ports: { ${side}: [ ${port} ] } }\n`);
    return only(r, "port-refused").map((f) => [f.severity, f.params.port, f.params.key, r.text.slice(...f.span)]);
  };
  assert.deepEqual(found("inputs", "{ name: clk }"), [["error", "clk", "name", "clk"]]);
  assert.deepEqual(found("outputs", "{ name: cb1 }"), [["error", "cb1", "name", "cb1"]]);
  assert.deepEqual(found("inputs", "{ name: x, pullup: yes }"), [["error", "x", "pullup", "yes"]]);
  assert.deepEqual(found("outputs", "{ name: x, open_drain: true }"), [["error", "x", "open_drain", "true"]]);
  assert.deepEqual(found("inouts", "{ name: x, enum: { A: 0 } }").map((f) => f[2]), ["enum"]);
  assert.deepEqual(found("inouts", "{ name: x, struct: [ { name: m } ] }").map((f) => f[2]), ["struct"]);
  assert.deepEqual(found("inouts", "{ name: x, constraint: 'x == 0' }").map((f) => f[2]), ["constraint"]);
  assert.deepEqual(found("outputs", "{ name: x, constraint: 'x != 0' }"), [["error", "x", "not-random", "'x != 0'"]]);
  assert.deepEqual(found("inouts", "{ name: x, constraint: 'x_oe == 0', randomize: no }").map((f) => f[2]), ["not-random"]);
  // legal on 1.9.0 (test:e2e asks it)
  assert.deepEqual(found("outputs", "{ name: x, pullup: true }"), []);
  assert.deepEqual(found("inputs", "{ name: x, pullup: no, open_drain: false, enum: { A: 0 }, constraint: 'x != 1' }"), []);
  assert.deepEqual(found("inouts", "{ name: x, open_drain: true, pullup: true, enum: {}, constraint: 'x_oe == 0' }"), []);
  for (const junk of ["~", "5", "{ name: 5, enum: 5 }", "{ constraint: x }"]) {
    assert.doesNotThrow(() => found("inouts", junk), junk);
  }
});

test("clock-no-port: a clock on a port the model's DUT does not have (validation, Dec 2026)", () => {
  const model = (...names) => ({
    modules: { d: { ports: [...names.map((name) => ({ name, width: 1, dir: "in" })), { name: "x", width: 8, dir: "in" }] } },
  });
  const found = (dut, more = "", m = model("clk", "clk_en_i", "rst_n"), opts) => {
    const r = check(B190(more, `dut: ${dut}`), m, opts);
    return only(r, "clock-no-port").map((f) => [f.severity, f.params, f.code, r.text.slice(...f.span)]);
  };
  // the user's own case: a domain renamed, then "back to a single clock"
  assert.deepEqual(found("{ name: d, clock: sysclk, reset: '' }"), [
    ["error", { port: "sysclk", dut: "d", repair: "clk" }, "quickuvm.clock-no-port:clk", "sysclk"],
  ]);
  assert.deepEqual(found("{ name: d, clock: clk, reset: '' }"), []);
  assert.deepEqual(found("{ name: d, reset: '' }"), [], "the default port, clk");
  assert.deepEqual(found("{ name: d, clock: sysclk, reset: '' }", "", model("a_clk", "b_clk"))[0][1], { port: "sysclk", dut: "d" }, "two clocks: no guess");
  // under a list the domain's NAME is the port, and no repair is offered
  assert.deepEqual(found("{ name: d, clock: clk, reset: '' }", "clock: [ { name: clk }, { name: sck } ]\n"), [
    ["error", { port: "sck", dut: "d", list: 1 }, undefined, "sck"],
  ]);
  // a mapping's `name` is the net — but next to a reset LIST the default port follows it
  assert.deepEqual(found("{ name: d, clock: clk, reset: '' }", "clock: { name: core }\n"), []);
  assert.deepEqual(found("{ name: d, clock: clk, reset: rst_n }", "clock: { name: core }\nreset: [ { name: rst_n } ]\n").map((f) => f[1].port), ["core"]);
  // nothing is connected, or nothing is known
  assert.deepEqual(found("{ name: d, clock: sysclk, reset: '', combinational: true }"), []);
  assert.deepEqual(found("{ name: d, clock: sysclk, reset: '' }", "kind: vip\n"), []);
  assert.deepEqual(found("{ name: d, clock: sysclk, reset: '' }", "subenvs: [ { name: u, config: u.yaml }, { name: v, config: v.yaml } ]\n"), []);
  assert.deepEqual(only(check(B190("", "dut: { name: d, clock: sysclk, reset: '' }")), "clock-no-port"), [], "no design loaded");
  for (const junk of ["[ ~, 5 ]", "5", "~", "[]"]) {
    assert.doesNotThrow(() => found("{ name: d, clock: sysclk }", `clock: ${junk}\n`), junk);
  }
});

test("dut-clock-unlisted: dut.clock must be one of the domains of a list", () => {
  const found = (dut, clock, more = "") => {
    const r = check(B190(`clock: ${clock}\n${more}`, `dut: ${dut}`));
    return only(r, "dut-clock-unlisted").map((f) => [f.severity, f.params.port, f.params.listed, r.text.slice(...f.span)]);
  };
  const two = "[ { name: clk_i }, { name: sck } ]";
  assert.deepEqual(found("{ name: d, clock: sysclk, reset: '' }", two), [["error", "sysclk", "clk_i, sck", "sysclk"]]);
  assert.deepEqual(found("{ name: d, clock: clk_i, reset: '' }", two), []);
  assert.deepEqual(found("{ name: d, clock: clk, reset: '' }", two), [], "the default is let through");
  assert.deepEqual(found("{ name: d, reset: '' }", two), []);
  assert.deepEqual(found("{ name: d, clock: sysclk, reset: '' }", "{ name: core, period: 4 }"), [], "a mapping's name is the net");
  assert.deepEqual(found("{ name: d, clock: sysclk, reset: '', combinational: true }", two), []);
  assert.deepEqual(found("{ name: d, clock: sysclk, reset: '' }", two, "kind: vip\n"), []);
  assert.doesNotThrow(() => found("{ name: d, clock: sysclk }", "[ ~, 5 ]"));
});

test("reset-undriven, passive: a reset only passive agents declare — not in a composed block", () => {
  const bench = (active, second = "") => `dut: { name: d, clock: clk, reset: rst_n }
agents:
  - { name: a, active: ${active}, ports: { inputs: [ { name: rst_n } ] } }
${second}`;
  const found = (t, opts) => only(check(t, undefined, opts), "reset-undriven").map((f) => [f.severity, f.params, f.code]);
  assert.deepEqual(found(bench("false")), [["error", { port: "rst_n", agent: "a", repair: "none", why: "passive" }, undefined]]);
  assert.deepEqual(found(bench("no")).length, 1, "YAML 1.1's no");
  assert.deepEqual(found(bench("true")), []);
  assert.equal(found(bench("false", "  - { name: b }\n"))[0]?.[1].why, "beside", "next to an agent that drives: 1.12.0 generates it, and nobody drives the reset");
  assert.deepEqual(found(bench("false"), { composedChild: true }), [], "another block drives the port");
  assert.deepEqual(found("kind: selftest\n" + bench("false")), []);
});

// ------------------------------------------------------------------------
// what the walk of Dec 2026 found: files quick-uvm refuses (or that do not
// elaborate) with no finding — each shape was asked of quick-uvm 1.12.0

const WALK = (agents, more = "", dut = "{ name: d, clock: clk, reset: '' }") =>
  `dut: ${dut}\nagents:\n${agents}\n${more}`;
const found = (kind, text, model, opts) =>
  check(text, model, opts).findings.filter((f) => f.kind === kind).map((f) => [f.severity, f.params]);
const count = (...a) => found(...a).length;

test("walk: a coverpoint that needs bins, a bin its field cannot hold", () => {
  const cov = (ports, cp, more = "") =>
    WALK(`  - { name: a, ports: { ${ports} } }`, `analysis: { coverage: [ { agent: a, coverpoints: [ ${cp} ] } ] }\n${more}`);
  const n = (...a) => found("coverpoint-refused", cov(...a)).map(([, p]) => p.why);
  assert.deepEqual(n("inputs: [ { name: x, width: 8 } ]", "{ field: x }"), ["needs-bins"]);
  assert.deepEqual(n("inputs: [ { name: x, width: 8 } ]", "{ field: x, bins: [ { name: b, range: [ 0, 256 ] } ] }"), ["range"]);
  assert.deepEqual(n("inputs: [ { name: x, width: 8 } ]", "{ field: x, bins: [ { name: b, range: [ 0, 255 ] } ] }"), []);
  assert.deepEqual(n("inputs: [ { name: x } ]", "{ field: x }"), [], "a single bit has automatic bins");
  assert.deepEqual(n("inputs: [ { name: x, width: 2, enum: { P: 0, Q: 1 } } ]", "{ field: x }"), [], "so has an enumeration");
  assert.deepEqual(n("inputs: [ { name: x, width: 8 } ]", "{ field: x, auto_bin_max: 4 }"), []);
  assert.deepEqual(n("inputs: [ { name: x, width: 8 } ]", "~, 5, { bins: 3 }"), [], "junk");
});

test("walk: a waived clock or reset; an agent's own port keeps its own finding", () => {
  const w = (dut, more = "", agents = "  - { name: a, ports: { inputs: [ { name: x } ] } }") =>
    found("waived-bench-net", WALK(agents, more, dut)).map(([s, p]) => [s, p.port, p.net]);
  assert.deepEqual(w("{ name: d, clock: clk, reset: rst_n, unverified_ports: [ clk, rst_n, scan ] }"), [
    ["error", "clk", "clock"], ["error", "rst_n", "reset"],
  ]);
  assert.deepEqual(w("{ name: d, unverified_ports: [ rst_n ] }"), [["error", "rst_n", "reset"]], "the default reset");
  assert.deepEqual(w("{ name: d, reset: '', unverified_ports: [ rst_n ] }"), []);
  assert.deepEqual(w("{ name: d, reset: '', unverified_ports: [ clk ] }", "kind: vip\n"), []);
  assert.deepEqual(w("{ name: d, reset: '', unverified_ports: [ clk ] }", "subenvs: [ { name: u, config: u.yaml } ]\n"), []);
  assert.deepEqual(w("{ name: d, reset: rst_n, unverified_ports: [ rst_n ] }", "", "  - { name: a, ports: { inputs: [ { name: rst_n } ] } }"), []);
});

test("walk: inouts are checked like the other ports, and the side is compared with the design", () => {
  const M = { modules: { d: { ports: [
    { name: "clk", dir: "in", width: 1 }, { name: "i", dir: "in", width: 4 }, { name: "o", dir: "out", width: 1 },
    { name: "sda", dir: "inout", width: 1 }, { name: "r", dir: "ref", width: 1 },
  ] } } };
  const io = (list) => `  - { name: a, ports: { inouts: [ ${list} ] } }`;
  assert.equal(count("port-orphan", WALK(io("{ name: gone }")), M), 1);
  assert.equal(count("width-mismatch", WALK(io("{ name: sda, width: 2 }")), M), 1);
  assert.equal(count("port-claimed", WALK(`${io("{ name: sda }")}\n  - { name: b, ports: { inouts: [ { name: sda } ] } }`), M), 1);
  assert.equal(count("ignored-and-mapped", WALK(io("{ name: sda }"), "", "{ name: d, reset: '', unverified_ports: [ sda ] }"), M), 1);
  assert.deepEqual(kinds(check(WALK(io("{ name: sda }")), M)), []);
  const side = (s, n) => found("port-direction", WALK(`  - { name: a, ports: { ${s}: [ { name: ${n}, width: ${n === "i" ? 4 : 1} } ] } }`), M);
  assert.deepEqual(side("inputs", "o"), [["warning", { port: "o", agent: "a", side: "inputs", dir: "out" }]]);
  assert.equal(side("outputs", "i").length, 1);
  assert.equal(side("inputs", "sda").length, 1);
  assert.equal(side("outputs", "sda").length, 1);
  for (const [s, n] of [["inputs", "i"], ["outputs", "o"], ["inouts", "sda"], ["inputs", "r"], ["inouts", "i"]]) {
    assert.deepEqual(side(s, n), [], `${n} under ${s}`);
  }
});

test("walk: the register model's bus agent, a passive responder, a clock the DUT cannot drive", () => {
  const rm = (agent, more = "", model = "") =>
    found("bus-agent", WALK(`  - { name: a, ${agent} ports: { inputs: [ { name: x } ] } }`, `register_model: { package: p, block: b, bus_agent: a ${model} }\n${more}`))
      .map(([s, p]) => [s, p.why]);
  assert.deepEqual(rm(""), []);
  assert.deepEqual(rm("mode: responder,"), [["error", "responder"]]);
  assert.deepEqual(rm("mode: responder, proactive: true,"), []);
  assert.deepEqual(rm("replicas: 2,"), [["error", "replicated"]]);
  assert.deepEqual(rm("active: no,"), [["error", "passive"]]);
  assert.deepEqual(rm("active: false,", "", ", reg_test: false"), [["error", "passive"]], "the map is given its sequencer in every test");
  assert.deepEqual(rm("from_vip: v.qvip,"), []);
  assert.deepEqual(found("bus-agent", WALK("  - { name: z }", "register_model: { bus_agent: a }\n")).map(([, p]) => p.why), ["unknown"]);
  assert.deepEqual(rm("<<: { proactive: true }, mode: responder,"), [], "a merge key is not judged");

  assert.equal(count("passive-responder", WALK("  - { name: a, mode: responder, active: false }")), 1);
  assert.equal(count("passive-responder", WALK("  - { name: a, mode: responder }\n  - { name: b, active: false }")), 0);

  const clk = (clock, more = "") => found("clock-source", WALK("  - { name: a }", `clock: ${clock}\n${more}`)).map(([, p]) => [p.clock, p.why]);
  assert.deepEqual(clk("{ period: 10, source: dut }"), [["clk", "none-left"]]);
  assert.deepEqual(clk("[ { name: clk, source: dut }, { name: sck } ]"), [["clk", "own-input"]]);
  assert.deepEqual(clk("[ { name: clk }, { name: sck, source: dut } ]"), []);
  assert.deepEqual(clk("[ { name: clk }, { name: sck, source: dut } ]", "reset: [ { name: r, clock: sck } ]\n"), [["sck", "reset"]]);
  assert.deepEqual(clk("[ ~, 5 ]"), []);
});

test("walk: enumerations and the ports a scoreboard names", () => {
  const en = (port) => found("enum-refused", WALK(`  - { name: a, ports: { inputs: [ { name: f, ${port} } ] } }`)).map(([, p]) => [p.why, p.label]);
  assert.deepEqual(en("enum: { ADD: 0, MUL: 2 }"), [["width", "MUL"]]);
  assert.deepEqual(en("width: 2, enum: { ADD: 1, MUL: 1 }"), [["twice", "MUL"]]);
  assert.deepEqual(en("width: 2, enum: { ADD: 0, MUL: 3 }"), []);
  assert.deepEqual(en("enum: { ADD: 0, MUL: 1 }"), []);
  assert.deepEqual(en("enum: 5"), []);
  const AG = `  - { name: c, ports: { outputs: [ { name: rdy }, { name: id, width: 4 } ] } }
  - { name: r, ports: { outputs: [ { name: tag, width: 4 } ] } }`;
  const sb = (e, more = "") => found("scoreboard-port", WALK(AG, `analysis: { scoreboards: [ ${e} ] }\n${more}`)).map(([, p]) => [p.field, p.port, p.node]);
  assert.deepEqual(sb("{ name: s, source: r, window: { boundary: rdy, length: 2 } }"), [["window", "rdy", "s"]]);
  assert.deepEqual(sb("{ name: s, source: c, window: { boundary: rdy, length: 2 } }"), []);
  assert.deepEqual(sb("{ name: s, source: c, monitor: r, match: out_of_order, match_key: id }"), [["match_key", "id", "s"]]);
  assert.deepEqual(sb("{ name: s, source: c, monitor: r, match: out_of_order, match_key: tag }"), []);
  assert.deepEqual(sb("{ name: s, source: u.a, monitor: u.b, match_key: tag }", "subenvs: [ { name: u, config: u.yaml } ]\n"), []);
});

test("walk: a constraint with a bracket too few or a name that is nothing — and no doubt about legal SystemVerilog", () => {
  const PORTS = `inputs: [ { name: flavor, width: 3, enum: { APPLE: 1, CHERRY: 2 } }, { name: len, width: 8 }, { name: en }, { name: sel, width: 2, struct: [ { name: hi } ] },
      { name: x, width: 8, constraint: C } ], inouts: [ { name: sda } ]`;
  const doubt = (constraint, more = "", ports = PORTS) => {
    const text = WALK(`  - { name: a, fields: [ { name: data } ], parameters: [ { name: W, default: 8 } ], ports: { ${ports.replace("constraint: C", `constraint: ${JSON.stringify(constraint)}`)} } }`, more);
    const r = found("constraint-suspect", text);
    r.forEach(([s]) => assert.equal(s, "warning"));
    return r.map(([, p]) => [p.why, p.what]);
  };
  assert.deepEqual(doubt("flavor inside {[1:5]"), [["bracket", "{"]]);
  assert.deepEqual(doubt("(x < 5"), [["bracket", "("]]);
  assert.deepEqual(doubt("x inside {[1:5)}"), [["bracket", ")"]]);
  assert.deepEqual(doubt("flavour != 0"), [["name", "flavour"]]);
  assert.deepEqual(doubt("x != 0 && flavor != CHERY"), [["name", "CHERY"]]);
  for (const legal of [
    "x inside {[1:5], 7, 8'hFF, 'h3a, 4'b1x_0z, 16'sd12}",
    "x dist { 0 := 1, [1:9] :/ 8 }",
    "en -> x != 0; !en -> x == '1;",
    "if (flavor == APPLE) { x < 4; } else { soft x == 9; }",
    "solve flavor before x; unique { x, len }",
    "foreach (data[i]) { data[i] < 10; i > 0 -> data[i] > data[i-1]; }",
    "foreach (data[i, j]) data[i][j] < 10;",
    "data.size() inside {[1:4]}; data.sum() with (int'(item)) < 100",
    "data.sum(q) with (q.index) < 100",
    "x == $countones(len); x < 2 ** W; $onehot(x)",
    "x == my_pkg::LIMIT; my_pkg::f(x) == 1",
    "int'(x) + unsigned'(len) < 300; signed'(x) >= 0",
    "sel.hi == 1; this.x != 0; sda_o == 1; sda_oe -> x == 1",
    "x != 0; // the flavour ) goes here",
    "x != 0 /* { nobody */",
    "f(x) == 1", // a function of a marked section
    "x < `LIMIT",
    "x < 1.5e3; x != UVM_HIGH",
    "disable soft x; x == 5;",
    "",
  ]) {
    assert.deepEqual(doubt(legal), [], legal);
  }
  assert.deepEqual(doubt("x < LIMIT", "project: { name: p, imports: [ my_pkg ] }\n"), [], "it may come from the package");
  assert.deepEqual(doubt("x < LIMIT", "", "inputs: [ { name: m, type: mode_e }, { name: x, constraint: C } ]"), [], "a value of a user type");
  assert.deepEqual(doubt("sel.lo == Z", "", "inputs: [ { name: sel, struct: [ { name: lo, enum: { Z: 0 } } ] }, { name: x, constraint: C } ]"), []);
  assert.doesNotThrow(() => check(WALK("  - { name: a, fields: 5, parameters: [ ~ ], ports: { inputs: [ ~, { constraint: 5 } ] } }")));
});

test("walk: a composed block with no agent is said on the block's own entry", () => {
  const top = WALK("  - { name: a }", "subenvs:\n  - { name: u, config: u.quickuvm.yaml }\n  - { name: v, config: v.quickuvm.yaml }\n");
  const none = (blocks) =>
    check(top, undefined, { blocks }).findings
      .filter((f) => f.params.what === "block-no-agent")
      .map((f) => [f.params.block, f.params.names, top.slice(...f.span)]);
  const full = { agents: [{ name: "b" }] };
  assert.deepEqual(none({ u: { dut: { name: "u" } }, v: full }), [["u", "u.quickuvm.yaml", "u.quickuvm.yaml"]]);
  assert.deepEqual(none({ u: { agents: [] }, v: { agents: null } }).map((x) => x[0]), ["u", "v"]);
  assert.deepEqual(none({ v: full }), [], "a block that was not read");
  assert.deepEqual(none({ u: { subenvs: [{ name: "w" }] }, v: full }), [], "a composition of its own");
  assert.deepEqual(none({ u: { agents: 5 }, v: full }), [], "half typed");
});

// ---- the independent review of Dec 2026 (30 Dec)

test("review: a built-in `type:` with no written width is no width this file says", () => {
  const model = { modules: { d: { ports: [{ name: "clk", width: 1, dir: "in" }, { name: "x", width: 8, dir: "in" }, { name: "y", width: 8, dir: "in" }] } } };
  const at = (port, more = "") =>
    kinds(check(`dut: { name: d, reset: '' }\nagents:\n  - { name: a, ports: { inputs: [ ${port} ] } }\n${more}`, model));
  const cov = "analysis: { coverage: [ { agent: a, coverpoints: [ { field: x } ] } ] }\n";
  for (const type of ["byte", "'logic [7:0]'", "int unsigned", "'[7:0]'"]) {
    assert.deepEqual(at(`{ name: x, type: ${type} }`, cov), [], type);
  }
  for (const type of ["logic", "bit", "reg", "'logic signed'", "'logic [0:0]'"]) {
    assert.deepEqual(at(`{ name: x, type: ${type} }`), ["width-mismatch"], `${type}: one wire in every release`);
  }
  // a written width the type contradicts
  assert.deepEqual(at("{ name: x, type: logic, width: 8 }"), ["type-width"]);
  assert.deepEqual(at("{ name: x, type: 'logic [3:0]', width: 8 }"), ["type-width"]);
  assert.deepEqual(at("{ name: x, type: int, width: 8 }"), []);
  assert.deepEqual(at("{ name: x, type: 'logic [7:0]', width_param: W }"), []);
  const fix = (port) => check(`dut: { name: d, reset: '' }\nagents:\n  - { name: a, ports: { inputs: [ ${port} ] } }\n`, model).findings.find((f) => f.kind === "width-mismatch");
  assert.equal(fix("{ name: x, type: 'logic [3:0]', width: 4 }").code, undefined, "the type goes first");
  assert.equal(fix("{ name: x, type: byte, width: 4 }").code, "quickuvm.width:a:x:8");
  assert.deepEqual(at("{ name: x, width_param: W }"), [], "a parameter's");
  assert.deepEqual(at("{ name: x, type: byte, width: 8 }"), []);
  assert.deepEqual(at("{ name: x, type: byte, width: 1 }"), ["width-mismatch"], "written, it is known");
  assert.deepEqual(at("{ name: x, type: 'p::t' }"), ["width-mismatch"], "a package's type without a width is one wire in every release");
  assert.deepEqual(at("{ name: x }"), ["width-mismatch"]);
});

test("review: a string's text and the struct's typedefs are no unknown names", () => {
  const doubt = (c) =>
    found(
      "constraint-suspect",
      WALK(`  - { name: a, constraints: [], ports: { inputs: [ { name: s, struct: [ { name: op, width: 2, enum: { X0: 0 } }, { name: in, struct: [ { name: v } ] } ] }, { name: x, width: 8, constraint: ${JSON.stringify(c)} } ] } }`, "")
    ).map(([, p]) => p.what);
  assert.deepEqual(doubt('x != 0 || $test$plusargs("some_thing")'), []);
  assert.deepEqual(doubt("s != s_t'(0); s_op_e'(x) == X0; s_in_t'(0) == 0"), []);
  assert.deepEqual(doubt("s != t_t'(0)"), ["t_t"]);
});

test("review: a reset nobody drives beside agents that drive, or held at 0", () => {
  const bench = (rsp, top = "") => `dut: { name: buf, clock: clk, reset: rst_n }\n${top}agents:
  - { name: cmd, ports: { inputs: [ { name: din, width: 8 } ] } }
  - ${rsp}
`;
  const why = (text, opts) => undriven(check(text, RST_MODEL, opts)).map((f) => [f.params.why, f.params.agent]);
  const PASSIVE = "{ name: rsp, active: false, ports: { inputs: [ { name: rst_n } ] } }";
  assert.deepEqual(why(bench(PASSIVE)), [["beside", "rsp"]]);
  assert.deepEqual(why(bench(PASSIVE), { composedChild: true }), [], "another block may drive it");
  assert.deepEqual(why(bench("{ name: rsp, active: false, ports: { inouts: [ { name: rst_n } ] } }")), [], "a pullup may");
  assert.deepEqual(why(bench("{ name: rsp, ports: { outputs: [ { name: rst_n } ] } }")), [["output", "rsp"]]);
  assert.deepEqual(why(bench("{ name: rsp, ports: { inputs: [ { name: rst_n } ] } }")), []);
  assert.deepEqual(why(bench("{ name: rsp, active: false, ports: { inputs: [ { name: other } ] } }")), []);
  const held = (rsp, top) => check(bench(rsp, top), RST_MODEL).findings.filter((f) => f.kind === "port-refused").map((f) => [f.params.key, f.params.by]);
  const OWN = (more) => `{ name: rsp, ports: { inputs: [ { name: rst_n, ${more} } ] } }`;
  assert.deepEqual(held(OWN("randomize: false")), [["reset-held", "randomize"]]);
  assert.deepEqual(held(OWN("rand_mode: false")), [["reset-held", "rand_mode"]]);
  assert.deepEqual(held(OWN("randomize: false"), "reset: { active_low: false }\n"), [], "0 releases it");
  assert.deepEqual(held(OWN("randomize: true")), []);
});

test("review: the DUT's clock port in an agent, a clock period with no half", () => {
  const port = (clock, name, top = "") =>
    check(`dut: { name: d, clock: ${clock}, reset: '' }\n${top}agents:\n  - { name: a, ports: { inputs: [ { name: ${name} } ] } }\n`, undefined)
      .findings.filter((f) => f.kind === "port-refused").map((f) => f.params.key);
  assert.deepEqual(port("ck", "ck"), ["dut-clock"]);
  assert.deepEqual(port("ck", "ck2"), []);
  assert.deepEqual(port("ck", "ck", "kind: vip\n"), []);
  const clock = (yaml, more = "", opts) => {
    const text = `dut: { name: d, reset: '' }\nclock: ${yaml}\n${more}`;
    return check(text, undefined, opts).findings.filter((f) => f.kind === "clock-period").map((f) => [f.params.clock, f.params.unit, f.params.finer, text.slice(...f.span)]);
  };
  assert.deepEqual(clock("{ period: 1 }"), [["clk", "ns", "ps", "1"]]);
  assert.deepEqual(clock("{ period: 1, unit: fs }"), [["clk", "fs", undefined, "1"]]);
  assert.deepEqual(clock("{ period: 1000, unit: ps }"), []);
  assert.deepEqual(clock("[ { name: a, period: 1, unit: us }, { name: b } ]"), [], "in ns it is 1000");
  assert.deepEqual(clock("[ { name: a, unit: us }, { name: b, period: 1 } ]"), [["b", "ns", "ps", "1"]]);
  assert.deepEqual(clock("[ { name: a }, { name: b, period: 1, source: dut } ]"), [], "a hint there");
  assert.deepEqual(clock("{ period: 1 }", "kind: vip\n"), []);
  // composed: a clocked block's clock is generated as it is (all of them share one
  // unit); a combinational one generates none
  assert.deepEqual(clock("{ period: 1 }", "", { composedChild: true }), [["clk", "ns", "ps", "1"]]);
  const comb = { dut: { name: "u", combinational: true, reset: "" } };
  assert.deepEqual(check("dut: { name: u, combinational: true, reset: '' }\nclock: { period: 1 }\n", undefined, { composedChild: true }).findings, []);
  // the top's own `clk` runs its boundary agents and the combinational blocks
  const two = "subenvs: [ { name: u, config: u.yaml }, { name: v, config: v.yaml } ]\n";
  const clocked = { dut: { name: "v" }, agents: [{ name: "v_a" }] };
  assert.deepEqual(clock("{ period: 1 }", two), [], "blocks that were not read");
  assert.deepEqual(clock("{ period: 1 }", two, { blocks: { u: clocked, v: clocked } }), [], "no clock of its own");
  assert.equal(clock("{ period: 1 }", two, { blocks: { u: comb, v: clocked } }).length, 1);
  assert.deepEqual(clock("{ period: 1 }", two, { blocks: { u: comb, v: clocked }, composedChild: true }), []);
  assert.equal(clock("{ period: 1 }", `${two}agents: [ { name: b } ]\n`).length, 1);
  assert.deepEqual(clock("{ period: 1 }", `${two}agents: [ { name: b, block: v } ]\n`), []);
});

test("an agent's `block:` that quick-uvm refuses, with the repair where there is one", () => {
  const two = "subenvs: [ { name: u, config: u.yaml }, { name: v, config: v.yaml } ]\n";
  const clocked = { dut: { name: "u", reset: "rst_n" }, reset: { external: true }, agents: [{ name: "u_a" }] };
  const comb = { dut: { name: "v", combinational: true, reset: "" }, agents: [{ name: "v_a" }] };
  const said = (agent, top = two, blocks = { u: clocked, v: comb }) => {
    const r = check(`dut: { name: t, combinational: true, reset: '' }\n${top}agents:\n  - ${agent}\n`, undefined, { blocks });
    return r.findings
      .filter((f) => f.kind === "agent-block-refused")
      .map((f) => [f.params.agent, f.params.block, f.params.why, f.severity, r.text.slice(...f.span), f.code]);
  };
  const H = "ports: { inputs: [ { name: x } ] }";
  assert.deepEqual(said(`{ name: h, block: u, ${H} }`), []);
  assert.deepEqual(said(`{ name: h, block: v, ${H} }`), [["h", "v", "combinational", "error", "v", "quickuvm.agent-block:h:"]]);
  assert.deepEqual(said(`{ name: h, block: u, clock: clk, ${H} }`), [["h", "u", "domains", "error", "u", "quickuvm.agent-block:h:u"]]);
  assert.deepEqual(said(`{ name: h, block: u, ${H} }`, ""), [["h", "u", "no-composition", "error", "u", "quickuvm.agent-block:h:"]]);
  assert.deepEqual(said(`{ name: h, block: w, ${H} }`), [["h", "w", "unknown", "error", "w", undefined]], "which block was meant is not ours to say");
  assert.deepEqual(said(`{ name: h, block: '', ${H} }`).map((x) => x[2]), ["unknown"]);
  assert.deepEqual(said(`{ name: h, block: u, ${H} }`, two, { u: { subenvs: [{ name: "x" }] } }).map((x) => x[2]), ["nested"]);
  const own = { dut: { name: "u", reset: "rst_n" }, agents: [{ name: "u_a", ports: { inputs: [{ name: "rst_n" }] } }] };
  assert.deepEqual(said(`{ name: h, block: u, ${H} }`, two, { u: own }).map((x) => [x[2], x[5]]), [["own-reset", undefined]]);
  assert.deepEqual(said(`{ name: v, from_vip: v.qvip, block: v }`).map((x) => x[2]), ["combinational"]);
  // agents of one name: the edit would take the first
  assert.deepEqual(said(`{ name: h, block: u, ${H} }\n  - { name: h, block: v, ${H} }`).map((x) => x[5]), [undefined]);
  // late on the block's clock: a warning for the generators that generate it
  const late = { u: { ...clocked, clock: { drive_offset_pct: 95 } } };
  setGeneratorVersion("1.13.0");
  assert.deepEqual(said(`{ name: h, block: u, ${H} }`, two, late).map((x) => [x[2], x[3]]), [["late", "error"]]);
  setGeneratorVersion("1.12.0");
  assert.deepEqual(said(`{ name: h, block: u, ${H} }`, two, late).map((x) => [x[2], x[3]]), [["late", "warning"]]);
  setGeneratorVersion(null);
  // the port named like the block's reset is the reset-port finding, once
  const port = check(`dut: { name: t, combinational: true, reset: '' }\n${two}agents:\n  - { name: h, block: u, ports: { inputs: [ { name: rst_n } ] } }\n`, undefined, { blocks: { u: clocked, v: comb } });
  assert.deepEqual(port.findings.map((f) => [f.kind, f.params.what]), [["composition-refused", "reset-port"]]);
  // not read, a merge key, a null, junk: nothing is claimed
  assert.deepEqual(said(`{ name: h, block: v, ${H} }`, two, null), []);
  assert.deepEqual(said(`{ name: h, block: , ${H} }`), []);
  assert.deepEqual(said(`{ <<: {}, name: h, block: w }`), []);
  assert.doesNotThrow(() => said("\n  - 5\n  - { block: 7 }", two, { u: 5, v: { dut: 3 } }));
  // review: the `clock:` / `reset:` go only where that is all quick-uvm has against the file
  const at = (agent, blocks) => said(agent, two, blocks).map((x) => [x[2], x[5]]);
  assert.deepEqual(at(`{ name: h, block: w, clock: clk, ${H} }`), [["unknown", undefined]]);
  assert.deepEqual(at(`{ name: h, block: '', clock: clk, ${H} }`), [["unknown", undefined]]);
  assert.deepEqual(at(`{ name: h, block: v, reset: rst_n, ${H} }`), [["combinational", undefined]], "two edits");
  assert.deepEqual(at(`{ name: h, block: u, clock: clk, ${H} }`, { v: comb }), [["domains", undefined]], "the block was not read");
  assert.deepEqual(at(`{ name: h, block: u, clock: clk, ports: { inputs: [ { name: rst_n } ] } }`), [["domains", undefined]]);
  // review: what is no text is no name, a list with the name in it included
  for (const b of ["[ u ]", "{ u: 1 }", "&b [ *b ]"]) {
    assert.deepEqual(at(`{ name: h, block: ${b}, ${H} }`), [["unknown", undefined]], b);
  }
  // review: a VIP's agent late on the block's clock, from what its manifest says (1.13.0)
  const vip = (own, clock) => ({ u: { ...clocked, clock }, v: comb, "vip:io": { agents: [{ name: "io", ports: { inputs: [{ name: "din" }] }, ...own }] } });
  const io = "{ name: io, from_vip: io.qvip, block: u }";
  setGeneratorVersion("1.13.0");
  assert.deepEqual(said(io, two, vip({ ref_drive_skew: 2 }, { period: 2 })).map((x) => [x[2], x[3], x[5]]), [["vip-late", "error", undefined]]);
  assert.deepEqual(at(io, vip({ ref_drive_skew: 1.6 }, [{ name: "clk", period: 2 }])), [["vip-late", undefined]], "rounded to a whole unit");
  for (const [own, clock] of [
    [{ ref_drive_skew: 2 }, { period: 3 }],
    [{ ref_drive_skew: 2 }, { period: 2, source: "dut" }],
    [{ ref_drive_skew: 2, active: false }, { period: 2 }],
    [{ ref_drive_skew: 2, ports: { outputs: [{ name: "q" }] } }, { period: 2 }],
    [{ ref_drive_skew: 2, mode: "responder", respond: "combinational" }, { period: 2 }],
    [{}, { period: 2 }],
    [{ ref_drive_skew: 2 }, { period: 0 }], // (refused for the period)
  ]) {
    assert.deepEqual(at(io, vip(own, clock)), [], JSON.stringify([own, clock]));
  }
  setGeneratorVersion("1.12.0");
  assert.deepEqual(said(io, two, vip({ ref_drive_skew: 2 }, { period: 2 })).map((x) => x[3]), ["warning"]);
  setGeneratorVersion(null);
});

test("1.13.0: a name a generated class has already is said where it is written", () => {
  const bench = `dut: { name: d, reset: '' }
agents:
  - { name: a, ports: { inputs: [ { name: x_e }, { name: x, enum: { R: 0 } } ], outputs: [ { name: create } ] }, sequences: [ { name: start }, { name: status } ] }
tests: [ { name: run }, { name: t, sequence: { agent: a, name: status } } ]
analysis: { scoreboards: [ { name: a_agnt, source: a } ] }
probes: [ { name: mon_cb, path: u.x } ]
register_model: { package: p, block: check, bus_agent: a }
`;
  const said = (text, opts) => {
    const r = check(text, undefined, opts);
    return r.findings.filter((f) => f.kind === "name-taken").map((f) => [f.params.owner, f.params.why, text.slice(...f.span), f.severity, f.params.old]);
  };
  const all = [
    ["port", "item", "create"],
    ["port", "port-type", "x_e"],
    ["sequence", "sequence", "start"],
    ["test", "test", "run"],
    ["sequence", "started", "status"],
    ["scoreboard", "environment", "a_agnt"],
    ["register", "register", "check"],
    ["probe", "probe", "mon_cb"],
  ];
  assert.deepEqual(said(bench), all.map((x) => [...x, "warning", 1]), "an older quick-uvm generates them");
  try {
    setGeneratorVersion("1.13.0");
    assert.deepEqual(said(bench), all.map((x) => [...x, "error", undefined]));
    const block = said(bench, { composedChild: true });
    assert.deepEqual(block.filter((x) => x[3] === "warning").map((x) => x[1]), ["test", "started"], "its parent does not generate its tests");
    assert.deepEqual(said("agents: 5\ntests: [ 1, , { name: 7 } ]\nanalysis: { scoreboards: x }\n"), []);
  } finally {
    setGeneratorVersion(null);
  }
});

test("1.13.0: pins driven a full period late, and coverage nothing would collect", () => {
  const find = (text, kind, opts) => check(text, undefined, opts).findings.filter((f) => f.kind === kind).map((f) => [f.params.clock ?? f.params.name, text.slice(...f.span)]);
  const late = (clock, agent = "", dut = "") => find(`dut: { name: d, reset: ''${dut} }\nclock: ${clock}\nagents: [ { name: a, ports: { inputs: [ { name: x } ] }${agent} } ]\n`, "clock-late");
  assert.deepEqual(late("{ period: 2, drive_offset_pct: 75 }"), [["clk", "75"]]);
  assert.deepEqual(late("{ period: 2, drive_offset_pct: 74 }"), []);
  assert.deepEqual(late("{ period: 2, drive_offset_pct: 75 }", ", active: false"), [], "it drives nothing");
  assert.deepEqual(late("{ period: 2, drive_offset_pct: 75 }", "", ", combinational: true"), [], "sampled whole");
  assert.deepEqual(late("{ period: 2, drive_offset_pct: 75 }", ", mode: responder, respond: combinational"), []);
  const finer = (opts) => check("dut: { name: d, reset: '' }\nclock: { period: 2, drive_offset_pct: 75 }\nagents: [ { name: a, ports: { inputs: [ { name: x } ] } } ]\n", undefined, opts).findings.find((f) => f.kind === "clock-late").params.finer;
  assert.equal(finer(), "ps");
  assert.equal(finer({ composedChild: true }), undefined, "the blocks of a composition share one unit");
  const two = "[ { name: p, period: 2, drive_offset_pct: 80 }, { name: q, unit: ps } ]";
  assert.deepEqual(late(two), [], "2 ns are 2000 ps");
  assert.deepEqual(late("[ { name: p }, { name: q, period: 2, drive_offset_pct: 80 } ]"), [], "no agent on it");
  assert.deepEqual(late("[ { name: p }, { name: q, period: 2, drive_offset_pct: 80 } ]", ", clock: q"), [["q", "80"]]);
  const cov = (text) => find(`layout: packaged\n${text}`, "coverage-dead");
  const vip = "agents: [ { name: v, from_vip: v.qvip } ]\nanalysis: { coverage: ";
  assert.deepEqual(cov(`${vip}[ { agent: v, coverpoints: [ { field: x } ] } ] }\n`).map((x) => x[0]), ["v"]);
  assert.deepEqual(cov(`${vip}[ v ] }\n`), []);
  const probe = "probes: [ { name: p, path: u.x, coverage: true } ]\n";
  assert.deepEqual(cov(`kind: selftest\n${probe}`).map((x) => x[0]), ["p"]);
  assert.deepEqual(cov(probe), []);
});

test("review: a composed block's reset that nobody drives is said on the top", () => {
  const block = (side, active = false) => ({ dut: { name: "v", reset: "rst_n" }, agents: [{ name: "v_a", active, ports: { [side]: [{ name: "rst_n" }] } }] });
  const top = (connections, v, opts = {}) =>
    check(
      `dut: { name: t, combinational: true, reset: '' }\nsubenvs:\n  - { name: u, config: u.yaml }\n  - { name: v, config: v.yaml }\n${connections}`,
      undefined,
      { blocks: { u: { dut: { name: "u" }, agents: [{ name: "u_a" }] }, v }, ...opts }
    ).findings.filter((f) => /^block-reset/.test(f.params.what)).map((f) => [f.params.what, f.params.block, f.params.port, f.params.names]);
  const wire = (key, port) => `connections: [ { ${key === "to" ? "from" : "src"}: u.q, ${key}: v.${port} } ]\n`;
  assert.deepEqual(top(wire("to", "i"), block("inputs")), [["block-reset", "v", "rst_n", "v_a"]]);
  assert.deepEqual(top("", block("inputs")), [["block-reset", "v", "rst_n", "v_a"]]);
  assert.deepEqual(top(wire("to", "rst_n"), block("inputs")), [], "a connection drives it");
  assert.deepEqual(top(wire("dst", "rst_n"), block("inputs")), []);
  assert.deepEqual(top("", block("inputs", true)), []);
  assert.deepEqual(top("", { ...block("inputs"), reset: { external: true } }), [], "the top drives it");
  assert.deepEqual(top("", block("inputs"), { composedChild: true }), [], "a connection above may feed it");
  assert.deepEqual(top("", null), [], "a block that was not read");
  assert.deepEqual(top(wire("to", "rst_n"), block("outputs", true)), [["block-reset-output", "v", "rst_n", "v_a"]]);
  // under `outputs` no other block can drive it: said in the block's own file too
  const own = (side, dut = ", reset: rst_n") => check(`dut: { name: v${dut} }\nagents:\n  - { name: a }\n  - { name: v_a, active: false, ports: { ${side}: [ { name: rst_n } ] } }\n`, undefined, { composedChild: true });
  assert.deepEqual(kinds(own("inputs")), []);
  assert.deepEqual(kinds(own("outputs")), ["reset-undriven"]);
  // nobody wrote `dut.reset`: a DUT that MAKES a reset called rst_n is generated
  assert.deepEqual(kinds(own("outputs", "")), []);
  assert.deepEqual(top("", { ...block("outputs", true), dut: { name: "v" } }), []);
  assert.deepEqual(top("", { ...block("inputs"), dut: { name: "v" } }), [["block-reset", "v", "rst_n", "v_a"]]);
});

console.log(`\ntest-configcheck: ${passed} tests passed.`);
