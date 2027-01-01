// Node tests for the pure inspector information-architecture (src/inspector.ts):
// which rows are relevant, which are merely rare, and which disappear entirely.
// The rule under test is "simple by default, powerful when needed": a row hidden by
// RELEVANCE must have a neighbouring control that reveals it, and a row hidden by
// RARITY must still be reachable under `advanced`. No DOM, no vscode.
//   npm run test:inspector

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-inspector-"));
const outFile = join(outDir, "inspector.mjs");
await esbuild.build({
  stdin: { contents: 'export * from "./src/inspector"; export { knobView } from "./src/knobs"; export { vipKey } from "./src/teststart";', resolveDir: process.cwd(), loader: "ts" },
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const {
  agentRows, blockChoices, portSummary, scoreboardRows, sequenceSummary, portRows, isBenchScope, rtlActionTarget,
  fieldGroups, summarizeValue, AGENT_SPEC, SCOREBOARD_SPEC, PORT_SPEC,
  knobChangedBy, knobHome, knobSummary, knobValueHeld, testValues, knobView, vipKey,
} = await import(pathToFileURL(outFile));

const focusFile = join(outDir, "panelfocus.mjs");
await esbuild.build({
  entryPoints: ["src/webview/panelfocus.ts"],
  outfile: focusFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { controlKeys } = await import(pathToFileURL(focusFile));

let passed = 0;
function test(name, fn) {
  fn();
  console.log(`  ok  ${name}`);
  passed++;
}
const all = (r) => [...r.basic, ...r.advanced];

test("the \"Runs on\" row: on a composition's own agent only, a VIP's included", () => {
  const top = { dut: { name: "t" }, subenvs: [{ name: "p1", config: "p.yaml" }, { name: "c1", config: "c.yaml" }, { name: "n1", config: "n.yaml" }] };
  const has = (a, cfg) => all(agentRows(a, cfg)).includes("block");
  assert.ok(has({ name: "h" }, top));
  assert.deepEqual(agentRows({ name: "v", from_vip: "v.qvip" }, top), { basic: ["block"], advanced: [] });
  assert.ok(!has({ name: "h" }, { dut: { name: "t" } }));
  assert.ok(!has({ name: "h" }));
  // provenance: written = bold with a reset; written where it has no use, still shown
  const of = (a, cfg) => fieldGroups(agentRows(a, cfg), a, AGENT_SPEC);
  const d = of({ name: "h", block: "p1" }, top).declared.find((x) => x.id === "block");
  assert.ok(d.modified && d.resettable);
  assert.ok(of({ name: "h" }, top).common.some((x) => x.id === "block"));
  assert.ok(of({ name: "h", block: "p1" }, { dut: { name: "t" } }).declared.some((x) => x.id === "block"));

  const clocked = { dut: { name: "p", reset: "rst_n" }, reset: { external: true } };
  const comb = { dut: { name: "c", combinational: true, reset: "" } };
  const blocks = { p1: clocked, c1: comb, n1: comb };
  const c = blockChoices(top, { name: "h" }, blocks);
  assert.equal(c.value, "");
  assert.deepEqual(c.options, [["", "the top's clock"], ["p1", "block p1"], ["c1", "block c1"], ["n1", "block n1"]]);
  assert.deepEqual(Object.keys(c.blocked), ["c1", "n1"]);
  assert.equal(c.notes.length, 1, "one reason, said once");
  assert.match(c.notes[0], /^c1, n1: it is combinational/);
  // a value no block has keeps its option, with the reason
  const odd = blockChoices(top, { name: "h", block: "zz" }, blocks);
  assert.equal(odd.value, "zz");
  assert.deepEqual(odd.options.at(-1), ["zz", "zz (no such block)"]);
  assert.match(odd.notes.at(-1), /^zz: there is no composed block "zz"/);
  // not read, and a VIP on a block without a reset: said, not blocked
  const unread = blockChoices(top, { name: "h" }, { p1: clocked });
  assert.deepEqual(unread.blocked, {});
  assert.match(unread.notes[0], /^c1, n1: its configuration was not read/);
  const vip = blockChoices(top, { name: "v", from_vip: "v.qvip" }, { p1: { dut: { name: "p", reset: "" } }, c1: clocked, n1: clocked });
  assert.deepEqual(vip.blocked, {});
  assert.deepEqual(vip.notes, ["p1: it has no reset, so a VIP whose interface takes one cannot run on it"]);
  assert.doesNotThrow(() => blockChoices({ subenvs: 5 }, { name: "h", block: 7 }, null));
  // review: an empty file, or one being written, was not read either
  const empty = blockChoices(top, { name: "h" }, { p1: {}, c1: { dut: null }, n1: clocked });
  assert.deepEqual(empty.blocked, {});
  assert.deepEqual(empty.notes.map((n) => n.slice(0, 37)), ["p1, c1: its configuration was not rea"]);
  // review: a VIP's agent whose pins would come late is not offered the block
  const fast = { ...clocked, clock: { period: 2 } };
  const io = { "vip:v": { agents: [{ name: "v", ports: { inputs: [{ name: "d" }] }, ref_drive_skew: 2 }] } };
  const late = blockChoices(top, { name: "v", from_vip: "v.qvip" }, { p1: fast, c1: clocked, n1: clocked, ...io });
  assert.deepEqual(Object.keys(late.blocked), ["p1"]);
  assert.match(late.notes[0], /^p1: the VIP drives its pins 2 ns after the clock edge, and the block's clock has a period of 2 ns/);
  // review: a list with the block's name in it is not that block
  assert.deepEqual(blockChoices(top, { name: "h", block: ["p1"] }, blocks).options.at(-1), ["[p1]", "[p1] (no such block)"]);
});

test("agentRows: an initiator shows NO responder knob", () => {
  const r = agentRows({ name: "cmd" });
  for (const hidden of [
    "respond",
    "request_valid",
    "request_ready",
    "reorder_by",
    "reorder_policy",
    "proactive",
  ]) {
    assert.ok(!all(r).includes(hidden), `${hidden} should not be shown on an initiator`);
  }
  // `mode` IS the discovery point, so it must stay visible and basic
  assert.ok(r.basic.includes("mode"));
  assert.ok(r.basic.includes("active"));
});

test("agentRows: responder reveals its knobs, `respond` gates the rest", () => {
  const onReq = agentRows({ name: "rd", mode: "responder" }); // respond defaults on_request
  assert.ok(onReq.basic.includes("request_valid"), "required by responder");
  assert.ok(onReq.basic.includes("request_ready"), "on_request publishes the request");
  assert.ok(onReq.advanced.includes("proactive"), "hybrid needs on_request");
  assert.ok(!all(onReq).includes("reorder_by"), "reorder is pipelined-only");

  const pipe = agentRows({ name: "rd", mode: "responder", respond: "pipelined" });
  assert.ok(pipe.basic.includes("reorder_by"), "required by pipelined");
  assert.ok(pipe.advanced.includes("reorder_policy"));
  assert.ok(pipe.basic.includes("request_ready"), "pipelined publishes the request too");
  assert.ok(!all(pipe).includes("proactive"), "proactive requires on_request");

  const comb = agentRows({ name: "rd", mode: "responder", respond: "combinational" });
  assert.ok(!all(comb).includes("request_ready"), "the driver reads the request itself");
  assert.ok(!all(comb).includes("proactive"));
});

test("agentRows: rare-but-always-valid knobs stay reachable under advanced", () => {
  const r = agentRows({ name: "cmd" });
  for (const rare of ["seq_item_style", "replicas"]) {
    assert.ok(r.advanced.includes(rare), `${rare} must stay reachable`);
    assert.ok(!r.basic.includes(rare), `${rare} is not an everyday choice`);
  }
});

test("scoreboardRows: the stream count decides match/window, and they never coexist", () => {
  const single = scoreboardRows({ name: "sbd", source: "cmd" });
  assert.ok(single.advanced.includes("window.boundary"), "windows need one stream");
  assert.ok(!all(single).includes("match"), "match needs two streams");
  assert.ok(!all(single).includes("window.length"), "no boundary yet => not a window");

  const windowed = scoreboardRows({
    name: "sbd", source: "cmd", window: { boundary: "done", length: 64 },
  });
  assert.ok(windowed.advanced.includes("window.length"));

  const two = scoreboardRows({ name: "sbd", source: "cmd", monitor: "rsp" });
  assert.ok(two.basic.includes("match"));
  assert.ok(!all(two).includes("window.boundary"), "a two-stream sb is strictly 1:1");
  assert.ok(!all(two).includes("match_key"), "match_key is out_of_order only");

  const ooo = scoreboardRows({
    name: "sbd", source: "cmd", monitor: "rsp", match: "out_of_order",
  });
  assert.ok(ooo.basic.includes("match_key"), "required by out_of_order");
});

test("portRows: open drain only on a 1-bit inout, pullup only once it is on", () => {
  assert.ok(!all(portRows("in", { name: "din", width: 8 })).includes("open_drain"));
  assert.ok(!all(portRows("inout", { name: "bus", width: 4 })).includes("open_drain"),
    "per-bit open drain on a vector needs a generate loop");
  const sda = portRows("inout", { name: "sda", width: 1 });
  assert.ok(sda.basic.includes("open_drain"));
  assert.ok(!sda.basic.includes("pullup"), "no pullup control until open drain is on");
  const od = portRows("inout", { name: "sda", width: 1, open_drain: true });
  assert.ok(od.basic.includes("pullup"), "mandatory once open drain is on");
});

test("portRows: enum yields to a hand-written type specifier", () => {
  const plain = portRows("in", { name: "op", width: 2 });
  assert.ok(plain.advanced.includes("enum"));
  assert.ok(!all(plain).includes("type_specifier_hint"));
  // enum/type/packed_dims/struct are exclusive: offering enum here would only earn a
  // refusal, so the row becomes an explanation instead
  const packed = portRows("in", { name: "op", width: 2, packed_dims: [2, 4] });
  assert.ok(packed.advanced.includes("type_specifier_hint"));
  assert.ok(!all(packed).includes("enum"));
});

// docs/08 R16 — the PROVENANCE rule: declared first (bold + reset), then the
// common rows with the default dimmed, then the rare ones
test("fieldGroups: an agent's declared keys come first, in the editor's order, bold when off the default", () => {
  const agent = {
    name: "cmd", interface: "cmd_if", sequence_item: "cmd_item",
    active: false, mode: "responder", request_valid: "req", replicas: 2,
    ports: { inputs: [{ name: "a" }] },
  };
  const g = fieldGroups(agentRows(agent), agent, AGENT_SPEC);
  assert.deepEqual(g.declared.map((f) => f.id), ["active", "mode", "request_valid", "replicas"]);
  assert.deepEqual(g.common.map((f) => f.id), ["respond", "request_ready"], "the relevant rows not declared");
  assert.deepEqual(g.all.map((f) => f.id), ["seq_item_style", "emit_when", "proactive"], "the rare rows not declared");
  assert.deepEqual(g.other, [
    { key: "interface", summary: "cmd_if", required: true, modified: false },
    { key: "sequence_item", summary: "cmd_item", required: true, modified: false },
  ], "declared keys without a row, read-only; name and ports live elsewhere");
  const by = Object.fromEntries(g.declared.map((f) => [f.id, f]));
  assert.equal(by.active.modified, true, "false differs from the default true");
  assert.equal(by.replicas.modified, true, "2 differs from the default 1");
  assert.equal(by.request_valid.required, true, "required by mode: responder (review): declared, not bold, no reset");
  assert.deepEqual(g.declared.map((f) => f.resettable), [true, true, false, true]);
  const respond = g.common.find((f) => f.id === "respond");
  assert.equal(respond.placeholder, "on_request", "the generator's default, to be shown dimmed");
  assert.equal(respond.declared, false);
});

test("fieldGroups: a declared key equal to the default is declared, not modified, still resettable", () => {
  const agent = { name: "cmd", active: true, ports: {} };
  const g = fieldGroups(agentRows(agent), agent, AGENT_SPEC);
  assert.deepEqual(g.declared.map((f) => [f.id, f.modified, f.resettable]), [["active", false, true]]);
  assert.deepEqual(g.common.map((f) => f.id), ["mode"]);
});

test("fieldGroups: a declared key relevance would HIDE still shows, after the visible ones", () => {
  // `respond: pipelined` on an initiator — the generator refuses it; the file says it
  const agent = { name: "cmd", mode: "initiator", respond: "pipelined", emit_when: "v" };
  const g = fieldGroups(agentRows(agent), agent, AGENT_SPEC);
  assert.deepEqual(g.declared.map((f) => f.id), ["mode", "emit_when", "respond"], "visible first (basic, advanced), hidden last");
  assert.ok(!g.common.some((f) => f.id === "respond") && !g.all.some((f) => f.id === "respond"));
});

test("fieldGroups: a scoreboard's required source is declared but never reset; nested keys resolve", () => {
  const sb = { name: "pkt_sb", source: "cmd", window: { boundary: "done", length: 4 }, reference_model: { language: "sv" } };
  const g = fieldGroups(scoreboardRows(sb), sb, SCOREBOARD_SPEC);
  const by = Object.fromEntries(g.declared.map((f) => [f.id, f]));
  assert.deepEqual(Object.keys(by), ["source", "reference_model.language", "window.boundary", "window.length"], "the editor's order: basic, then advanced");
  assert.equal(by.source.resettable, false);
  assert.equal(by.source.modified, false, "required: there is no default to differ from");
  assert.equal(by["reference_model.language"].modified, false, "sv is the default");
  assert.equal(by["window.length"].modified, false, "required next to its boundary (review): not bold");
  assert.equal(by["window.length"].resettable, false, "and no reset");
  assert.deepEqual(g.other, [], "window and reference_model are covered by their dotted rows");
  assert.deepEqual(g.common.map((f) => f.id), ["monitor"]);
  assert.deepEqual(g.all.map((f) => f.id), [], "no latency bound on one stream (quick-uvm 1.9.0 refuses it)");
  // … unless the file has it: a declared key is always shown, to be removed
  const timed = { ...sb, max_latency: 4 };
  assert.ok(fieldGroups(scoreboardRows(timed), timed, SCOREBOARD_SPEC).declared.some((f) => f.id === "max_latency" && f.resettable));
  const two = { name: "sbd", source: "cmd", monitor: "rsp", match: "out_of_order", match_key: "id" };
  const g2 = fieldGroups(scoreboardRows(two), two, SCOREBOARD_SPEC);
  assert.deepEqual(g2.declared.map((f) => f.id), ["source", "monitor", "match", "match_key"]);
  assert.equal(g2.common.find((f) => f.id === "match")?.placeholder, undefined, "match is declared");
});

test("fieldGroups: a port without a width shows the default 1 dimmed; a declared width is bold", () => {
  const bare = { name: "a" };
  const g = fieldGroups(portRows("in", bare), bare, PORT_SPEC);
  assert.deepEqual(g.declared, []);
  assert.equal(g.common.find((f) => f.id === "width")?.placeholder, "1");
  const wide = { name: "d", width: 8, packed_dims: [2] };
  const g2 = fieldGroups(portRows("in", wide), wide, PORT_SPEC);
  assert.deepEqual(g2.declared.map((f) => [f.id, f.modified]), [["width", true]]);
  assert.deepEqual(g2.other, [{ key: "packed_dims", summary: "1 item", required: false, modified: true }]);
  assert.ok(g2.all.some((f) => f.id === "type_specifier_hint"), "a hint row is never declared");
});

test("review: a key another key REQUIRES is declared but never reset, nor bold; the enabler resets with a note", () => {
  const r = { name: "cmd", mode: "responder", request_valid: "req", respond: "pipelined", reorder_by: "id" };
  const g = fieldGroups(agentRows(r), r, AGENT_SPEC);
  const by = Object.fromEntries(g.declared.map((f) => [f.id, f]));
  assert.deepEqual([by.request_valid.resettable, by.request_valid.modified, by.request_valid.required], [false, false, true]);
  assert.deepEqual([by.reorder_by.resettable, by.reorder_by.required], [false, true]);
  assert.equal(by.mode.resettable, true, "the enabling key resets: its cascade drops the dependents");
  assert.match(by.mode.resetNote, /responder-only keys/);
  assert.match(by.respond.resetNote, /reorder_by/);
  // an initiator with a stray request_valid: not required there, so it resets
  const i = { name: "cmd", request_valid: "req" };
  const gi = fieldGroups(agentRows(i), i, AGENT_SPEC);
  assert.equal(gi.declared.find((f) => f.id === "request_valid")?.resettable, true);
  const sb = { name: "s", source: "a", monitor: "b", match: "out_of_order", match_key: "k" };
  const bs = Object.fromEntries(fieldGroups(scoreboardRows(sb), sb, SCOREBOARD_SPEC).declared.map((f) => [f.id, f]));
  assert.equal(bs.match_key.resettable, false, "required by out_of_order");
  assert.equal(bs.match.resettable, true);
  assert.match(bs.match.resetNote, /match_key/);
  const win = { name: "w", source: "a", window: { boundary: "done", length: 4 } };
  const bw = Object.fromEntries(fieldGroups(scoreboardRows(win), win, SCOREBOARD_SPEC).declared.map((f) => [f.id, f]));
  assert.equal(bw["window.length"].resettable, false, "a window without a length is invalid: no reset");
  assert.equal(bw["window.boundary"].resettable, true);
  assert.match(bw["window.boundary"].resetNote, /whole window/);
});

test("review: the read-only rows know the schema defaults — assertions: false and idle: {} are not modified", () => {
  const a = { name: "cmd", assertions: false, idle: {}, sequences: [{ name: "s" }], interface: "i", rand: 1 };
  const g = fieldGroups(agentRows(a), a, AGENT_SPEC);
  assert.deepEqual(g.other.map((o) => [o.key, o.modified, o.required]), [
    ["assertions", false, false],
    ["idle", false, false],
    // `sequences` is NOT here: it has an editor of its own (the Sequences section, D28)
    ["interface", false, true],
    ["rand", true, false],
  ], "a key with no known default is modified by any value");
});

test("summarizeValue: scalars as text, lists by count, maps by keys", () => {
  assert.equal(summarizeValue("x"), "x");
  assert.equal(summarizeValue(3), "3");
  assert.equal(summarizeValue(false), "false");
  assert.equal(summarizeValue([1, 2]), "2 items");
  assert.equal(summarizeValue({ a: 1, b: 2 }), "{a, b}");
  assert.equal(summarizeValue({}), "{}");
});

test("isBenchScope: bench sections show only with NO component selected", () => {
  assert.equal(isBenchScope(undefined), true); // the tree root selects nothing
  for (const kind of ["tbagent", "tbsb", "tbcov", "tbsubenv"]) {
    assert.equal(isBenchScope(kind), false, kind);
  }
});

// ---------------------------------------------------------------- docs/08 R9
const { multiGroups, MULTI_FIELDS } = await import(pathToFileURL(outFile));
const node = (id, kind, label, extra = {}) => ({ id, kind, label, ...extra });
const MCFG = {
  agents: [
    { name: "cmd" },
    { name: "rsp", active: false },
    { name: "aux", active: true, seq_item_style: "field_macros" },
    { name: "vip", from_vip: "lib.qvip" },
  ],
  analysis: {
    scoreboards: [
      { name: "sb_a", source: "cmd", monitor: "rsp", max_latency: 4 },
      { name: "sb_b", source: "cmd", monitor: "rsp", max_latency: 4 },
      { name: "sb_c", source: "cmd", monitor: "rsp" },
      { name: "dup", source: "cmd" },
      { name: "dup", source: "rsp" },
    ],
  },
};
const fieldsOf = (g) => Object.fromEntries(g.fields.map((f) => [f.id, f.value]));

test("R9: two agents with the same role share it; a differing one reads as mixed (null)", () => {
  const same = multiGroups(MCFG, [node("agent:cmd", "tbagent", "cmd"), node("agent:aux", "tbagent", "aux")]);
  assert.equal(same.length, 1);
  assert.equal(same[0].kind, "agent");
  assert.deepEqual(same[0].names, ["cmd", "aux"], "the selection's order");
  // `cmd` does not declare `active`, `aux` declares the default: the EFFECTIVE
  // value is the same, so this is not "mixed"
  assert.deepEqual(fieldsOf(same[0]), { active: "true", seq_item_style: null },
    "active agrees (undeclared == declared default); the style differs");
  const mixed = multiGroups(MCFG, [node("agent:cmd", "tbagent", "cmd"), node("agent:rsp", "tbagent", "rsp")]);
  assert.deepEqual(fieldsOf(mixed[0]), { active: null, seq_item_style: "manual" });
});

test("R9: one editable component is not a group; ghosts and VIP references are left out", () => {
  assert.deepEqual(multiGroups(MCFG, [node("agent:cmd", "tbagent", "cmd")]), []);
  assert.deepEqual(
    multiGroups(MCFG, [node("agent:cmd", "tbagent", "cmd"), node("agent:vip", "tbagent", "vip")]),
    [],
    "a VIP reference takes {name, from_vip} only: one editable agent left"
  );
  const g = multiGroups(MCFG, [
    node("agent:cmd", "tbagent", "cmd"),
    node("agent:rsp", "tbagent", "rsp"),
    node("agent:vip", "tbagent", "vip"),
    node("agent:ghost", "tbagent", "cmd", { inferred: true }),
    node("agent:gone", "tbagent", "gone"), // not in the config any more
  ]);
  assert.deepEqual(g[0].names, ["cmd", "rsp"], "only what the edit can reach");
  assert.deepEqual(multiGroups(null, [node("agent:cmd", "tbagent", "cmd")]), []);
  assert.deepEqual(multiGroups(MCFG, []), []);
});

test("a pullup is a statement next to open drain, and a key with a reset anywhere else (quick-uvm 1.9.0)", () => {
  const of = (kind, p) => fieldGroups(portRows(kind, p), p, PORT_SPEC).declared.find((f) => f.id === "pullup");
  assert.equal(of("inout", { name: "sda", open_drain: true, pullup: true }).resettable, false);
  assert.equal(of("in", { name: "x", pullup: true }).resettable, true, "refused there: the way to take it away");
  assert.equal(of("out", { name: "irq_n", pullup: true }).resettable, true);
});

test("R9: scoreboards share max_latency; an unset one makes it mixed, a duplicate name is left out", () => {
  const ab = multiGroups(MCFG, [node("sb:sb_a", "tbsb", "sb_a"), node("sb:sb_b", "tbsb", "sb_b")]);
  assert.equal(ab[0].kind, "scoreboard");
  assert.deepEqual(fieldsOf(ab[0]), { max_latency: "4" });
  const ac = multiGroups(MCFG, [node("sb:sb_a", "tbsb", "sb_a"), node("sb:sb_c", "tbsb", "sb_c")]);
  assert.deepEqual(fieldsOf(ac[0]), { max_latency: null }, "4 vs. unset");
  const cc = multiGroups({ analysis: { scoreboards: [{ name: "x", source: "a", monitor: "b" }, { name: "y", source: "a", monitor: "b" }] } },
    [node("sb:x", "tbsb", "x"), node("sb:y", "tbsb", "y")]);
  assert.deepEqual(fieldsOf(cc[0]), { max_latency: "" }, "both unset: shared, and empty (no default)");
  // one of them single-stream: no bound can be set on both
  const single = multiGroups({ analysis: { scoreboards: [{ name: "x", source: "a", monitor: "b" }, { name: "y", source: "a" }] } },
    [node("sb:x", "tbsb", "x"), node("sb:y", "tbsb", "y")]);
  assert.deepEqual(fieldsOf(single[0]), {});
  // `dup` exists twice: the by-name mutation would edit the first one twice
  assert.deepEqual(
    multiGroups(MCFG, [node("sb:dup", "tbsb", "dup"), node("sb:dup#2", "tbsb", "dup"), node("sb:sb_a", "tbsb", "sb_a")]),
    [],
    "neither duplicate counts: one editable scoreboard left"
  );
  // what is edited on several scoreboards, a cross-block one (xsb:) cannot have
  assert.deepEqual(
    multiGroups(MCFG, [node("xsb:sb_a", "tbsb", "sb_a"), node("sb:sb_b", "tbsb", "sb_b")]),
    []
  );
});

test("R9: a config with a null list entry or a non-list section does not throw", () => {
  const holes = {
    agents: [{ name: "cmd" }, null, { name: "rsp" }],
    analysis: { scoreboards: [null, { name: "x", source: "cmd" }, { name: "y", source: "cmd" }] },
  };
  const g = multiGroups(holes, [
    node("agent:cmd", "tbagent", "cmd"), node("agent:rsp", "tbagent", "rsp"),
    node("sb:x", "tbsb", "x"), node("sb:y", "tbsb", "y"),
  ]);
  assert.deepEqual(g.map((x) => x.names), [["cmd", "rsp"], ["x", "y"]]);
  assert.deepEqual(multiGroups({ agents: "foo", analysis: { scoreboards: 5 } }, [
    node("agent:cmd", "tbagent", "cmd"), node("agent:rsp", "tbagent", "rsp"),
  ]), []);
});

test("R9: a mixed-kind selection gives one group per kind that has two", () => {
  const g = multiGroups(MCFG, [
    node("agent:cmd", "tbagent", "cmd"),
    node("sb:sb_a", "tbsb", "sb_a"),
    node("agent:rsp", "tbagent", "rsp"),
    node("sb:sb_b", "tbsb", "sb_b"),
    node("cov:cmd", "tbcov", "cmd_cov"),
  ]);
  assert.deepEqual(g.map((x) => [x.kind, x.names]), [
    ["agent", ["cmd", "rsp"]],
    ["scoreboard", ["sb_a", "sb_b"]],
  ]);
  // two agents and ONE scoreboard: only the agents
  const h2 = multiGroups(MCFG, [
    node("agent:cmd", "tbagent", "cmd"), node("agent:rsp", "tbagent", "rsp"), node("sb:sb_a", "tbsb", "sb_a"),
  ]);
  assert.deepEqual(h2.map((x) => x.kind), ["agent"]);
});

test("R9: the bulk fields stay the ones that need nothing per component", () => {
  // `mode` (needs request_valid) and `match` (needs match_key) must never be
  // bulk-editable: set on several components they leave configs the generator
  // refuses and no validation finding reports
  assert.deepEqual([...MULTI_FIELDS.agent], ["active", "seq_item_style"]);
  assert.deepEqual([...MULTI_FIELDS.scoreboard], ["max_latency"]);
  for (const f of MULTI_FIELDS.agent) {
    assert.ok(AGENT_SPEC.rows.includes(f), `${f} is a row the agent editor knows`);
  }
  for (const f of MULTI_FIELDS.scoreboard) {
    assert.ok(SCOREBOARD_SPEC.rows.includes(f));
  }
});

test("rtlActionTarget: the ONE selected instance block, else the view's own instance", () => {
  // the schematic of demo_top, as the scene hands its nodes over
  const nodes = [
    { id: "bus_i", kind: "iface", instPath: "demo_top.bus_i" },
    { id: "u_soc", kind: "instance", instPath: "demo_top.u_soc" },
    { id: "g_ch[0..2].u_ch", kind: "fold", instPath: null },
    { id: "u_add", kind: "instance", instPath: "demo_top.u_add" },
  ];
  const at = (sel, mode = "schematic", view = "demo_top") =>
    rtlActionTarget(view, mode, nodes, new Set(sel));
  // the case of the manual validation: u_soc clicked in demo_top's schematic —
  // "Set as DUT" is about u_soc, not about the view it happens to be drawn in
  assert.equal(at(["u_soc"]), "demo_top.u_soc");
  assert.equal(at([]), "demo_top", "nothing selected: the view's module");
  // what does not name ONE module to verify falls back to the view
  assert.equal(at(["bus_i"]), "demo_top", "an interface instance is not a DUT");
  assert.equal(at(["g_ch[0..2].u_ch"]), "demo_top", "a fold has no single instance");
  assert.equal(at(["u_soc", "u_add"]), "demo_top", "two blocks do not name one");
  assert.equal(at(["u_soc.clk"]), "demo_top", "a pin is not a block");
  assert.equal(at(["u_soc", "u_soc.clk"]), "demo_top", "a block and a pin: not exactly one block");
  // a symbol view has no blocks: an id that happens to match a node of another
  // view's scene must not redirect the action
  assert.equal(at(["u_soc"], "symbol"), "demo_top");
  assert.equal(rtlActionTarget("demo_top", "schematic", undefined, new Set(["u_soc"])), "demo_top", "no scene yet");
  assert.equal(rtlActionTarget(undefined, "schematic", nodes, new Set()), undefined, "no view: no target");
});

// the panel is rebuilt on every edit: the field the user moved to is found again by
// what it is — leaving Enum moves its row up, and Constraint is no longer where it was
const panel = (...flavorRows) => [
  { kind: "section", text: "Agent properties" },
  { kind: "control", text: "Role", slot: 0 },
  { kind: "group", text: "flavor (in)" },
  ...flavorRows,
  { kind: "group", text: "color (in)" },
  { kind: "control", text: "Constraint", slot: 0 },
  { kind: "control", text: "Enum", slot: 0 },
];
const field = (text, slot = 0) => ({ kind: "control", text, slot });

test("controlKeys: a field keeps its key when another row moves out of its group", () => {
  const before = controlKeys(panel(field("Width"), field("Constraint"), field("Enum")));
  const after = controlKeys(panel(field("Width"), field("Enum"), field("Enum", 1), field("Constraint")));
  assert.equal(before[4], after[6], "Constraint of flavor");
  assert.equal(before[5], after[4], "Enum of flavor");
  assert.notEqual(after[4], after[5], "the field and its reset button");
});

test("controlKeys: the same label on two ports, and twice in one place, stays apart", () => {
  const keys = controlKeys(panel(field("Constraint"), field("Constraint"))).filter(Boolean);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(keys.length, 5, "a heading has no key");
});

test("controlKeys: a new section forgets the port before it", () => {
  const rows = [{ kind: "section", text: "Scoreboard" }, field("Match")];
  assert.equal(controlKeys([{ kind: "group", text: "flavor (in)" }, ...rows])[2], controlKeys(rows)[1]);
});

test("controlKeys: in the property tree the entry decides, not the headings above", () => {
  const at = (path, text, slot = 0) => ({ kind: "control", text, slot, path });
  const [a, b, c] = controlKeys([at("port:jb.flavor", "Constraint"), at("port:jb.color", "Constraint"), at("port:jb.color", "", -1)]);
  assert.equal(new Set([a, b, c]).size, 3);
  // another heading above, the entry moved in its list: the same key
  assert.equal(controlKeys([{ kind: "section", text: "Problems" }, at("port:jb.color", "Constraint")])[1], b);
});

test("summaries: what the entry is, then only what is not ordinary", () => {
  assert.equal(portSummary("in", { name: "a" }), "in · 1 bit");
  assert.equal(
    portSummary("in", { name: "a", width: 3, enum: { A: 1 }, constraint: "a != 0", randomize: false }),
    "in · 3 bits · enum · constraint · not random"
  );
  assert.equal(portSummary("out", { name: "a", randomize: false, type: "pkg::t" }), "out · pkg::t", "an output is never random");
  assert.equal(portSummary("inout", { name: "sda", open_drain: true }), "inout · 1 bit · open drain");
  assert.equal(sequenceSummary({ name: "s" }), "random · 100 items");
  assert.equal(sequenceSummary({ name: "s", kind: "incrementing", field: "step", count: 1 }), "incrementing · step · 1 item");
  assert.equal(sequenceSummary({ name: "s", kind: "nested", steps: ["a", "b"] }), "nested · 2 steps");
  assert.equal(sequenceSummary({ name: "s", kind: "nested", steps: 5 }), "nested · 0 steps", "junk while typing");
});

test("review: a width next to a built-in type has no reset glyph", () => {
  const width = (p) => fieldGroups(portRows(p, "in"), p, PORT_SPEC).declared.find((f) => f.id === "width");
  assert.equal(width({ name: "x", type: "int", width: 1 }).resettable, false);
  assert.equal(width({ name: "x", width: 8 }).resettable, true);
});

test("configuration fields: one line each, who changes them, which value is held", () => {
  const config = {
    agents: [{ name: "jb", knobs: [{ name: "idle", width: 8, default: "0x10" }, { name: "on", width: 1, default: 1 }, { name: "pace", enum: { slow: 0, fast: 1, max: 9 }, default: "slow" }, { name: "odd", width: 99, default: 0 }] }],
    knobs: { test: [{ name: "rounds", type: "int", default: -2 }] },
    tests: [{ name: "t1", knobs: { "jb.idle": 3, "jb.pace": "fast" } }, { name: "t2", knobs: { "jb.idle": "0xFF" } }, { name: "t3", knobs: { "jb.idle": 16, "jb.on": "1" } }],
    regress: { tests: [{ name: "t1", runs: [{ name: "r9", plusargs: { "knob.jb.idle": 9 } }] }] },
  };
  const of = (address) => knobView(config).fields.get(address);
  assert.deepEqual(["jb.idle", "jb.on", "jb.pace", "jb.odd", "test.rounds"].map((a) => knobSummary(of(a))), [
    "8 bits · default 16", "1 bit · default 1", "slow, fast or max · default slow", "not valid: quick-uvm refuses it", "int · default -2",
  ]);
  // (a test that says the default, t3, changes nothing)
  assert.equal(knobChangedBy(config, of("jb.idle")), "t1 = 3, t2 = 255");
  assert.equal(knobChangedBy(config, of("jb.on")), "");
  assert.deepEqual(["slow", "fast", "max"].map((v) => knobValueHeld(config, of("jb.pace"), v)), ["it is the default", "t1 gives it", null]);
  assert.match(knobValueHeld(config, { ...of("jb.pace"), form: { kind: "enum", labels: ["max"], values: {} } }, "max"), /at least one/);
  // the editor of the fields draws them, not the read-only row of a key without one
  const rows = fieldGroups(agentRows(config.agents[0]), config.agents[0], AGENT_SPEC);
  assert.ok(!JSON.stringify(rows).includes("knobs"), JSON.stringify(rows));
});

test("configuration fields of a test: what it gives, what it may give, what was not read", () => {
  const config = {
    agents: [{ name: "v", from_vip: "v.qvip" }, { name: "w", from_vip: "w.qvip" }],
    subenvs: [{ name: "left", config: "left.yaml" }, { name: "deep", config: "deep.yaml" }],
    knobs: { env: [{ name: "strict", width: 1, default: 1 }] },
    tests: [{ name: "t1", knobs: { "left.a.idle": 3, "w.len": 5, "env.nope": 1 } }, { name: "t2", knobs: 5 }],
  };
  const blocks = {
    left: { dut: { name: "l" }, agents: [{ name: "a", knobs: [{ name: "idle", width: 8, default: 0 }] }], knobs: { env: [{ name: "mode", width: 1, default: 0 }] } },
    [vipKey("v")]: { agents: [{ name: "v", knobs: [{ name: "gap", width: 4, default: 1 }] }] },
  };
  const t1 = testValues(config, "t1", blocks);
  assert.deepEqual(t1.given.map((g) => [g.address, g.home ?? null, g.unread ?? null, Boolean(g.field)]), [
    ["left.a.idle", "declared in block left (left.yaml)", null, true],
    ["w.len", null, "w", false],
    ["env.nope", null, null, false],
  ]);
  assert.deepEqual(t1.free.map((f) => [f.field.address, f.home]), [
    ["env.strict", null], ["v.gap", "declared in the VIP of agent v (v.qvip)"], ["left.mode", "declared in block left (left.yaml)"],
  ]);
  assert.deepEqual(t1.unread, ["w", "deep"]);
  assert.deepEqual(testValues(config, "t2", blocks).given, []);
  assert.deepEqual(testValues(null, "t1"), { given: [], merged: [], free: [], unread: [] });
  // nothing was read (a file's own editor): everything of theirs is unknown
  assert.deepEqual(testValues(config, "t1").given.map((g) => g.unread ?? null), ["left", "w", null]);
});

test("configuration fields of a test: the values a merge key brings are shown apart", () => {
  const knobs = ["idle", "gap", "len"].map((name) => ({ name, width: 8, default: 0 }));
  const of = (test) => {
    const { given, merged, free } = testValues({ agents: [{ name: "a", knobs }], tests: [test] }, "t");
    return [given.map((g) => `${g.address}=${g.value}`), merged.map((g) => `${g.address}=${g.value}`), free.map((f) => f.field.address)];
  };
  assert.deepEqual(of({ "<<": { knobs: { "a.idle": 3 } }, name: "t" }), [[], ["a.idle=3"], ["a.idle", "a.gap", "a.len"]]);
  // within the values: what is written here is what counts, so the merged one may be given here
  assert.deepEqual(of({ name: "t", knobs: { "<<": [{ "a.idle": 3, "a.gap": 1 }], "a.gap": 2 } }), [["a.gap=2"], ["a.idle=3"], ["a.idle", "a.len"]]);
  assert.deepEqual(of({ "<<": { knobs: { "a.idle": 3 } }, name: "t", knobs: { "a.gap": 2 } }), [["a.gap=2"], [], ["a.idle", "a.len"]]);
});

console.log(`\ntest-inspector: ${passed} tests passed.`);
