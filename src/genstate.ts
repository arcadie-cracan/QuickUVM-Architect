// Generation-state detection (docs/07 line 1): which verification-tree / TB-diagram
// elements have NO generated code behind them yet. PURE (no `vscode`), testable in
// Node (scripts/test-genstate.mjs).
//
// The input is the `quick-uvm manifest` JSON (QuickUVM >= 1.1.0): a map of config
// ELEMENT (owner) -> generated files, each with an on-disk `exists` flag when the
// manifest was produced with `-o`. This is the ROBUST detection source — the owner
// is captured where the element is known in the generator, so it is correct even
// where the filename drops the element's name (a flat scoreboard `sbd` ->
// `<dut>_scoreboard.svh`). We never re-derive the element->file map from filenames.

import type { QuvmConfig } from "./quickuvm";
import { sequencesOf } from "./sequences";
import { testsOf } from "./teststart";

export interface ManifestFile {
  file: string;
  exists: boolean;
}

export interface ManifestElement {
  owner: string;
  files: ManifestFile[];
}

export interface Manifest {
  version: string;
  layout: string;
  kind: string;
  output_dir: string;
  elements: ManifestElement[];
}

/**
 * Map a manifest OWNER to the verification-tree / TB-diagram element id it
 * decorates, or `null` when the owner has no decoratable node:
 *   - `agent:<name>`      -> `agent:<name>`   (direct)
 *   - `scoreboard:<name>` -> `sb:<name>`      (the diagram/tree uses the `sb:` prefix)
 *   - `probes`            -> `probes`
 *   - `vseq:<name>`       -> `vsqr`           (all vseqs share the one vsqr node)
 *   - `test:<name>`       -> itself          (the frame and the row, D37)
 *   - `aggregate` / `register_model` / `vip` -> null
 *     (whole-config files, or elements with no dedicated TB node yet)
 * No owner maps to `cov:<agent>`: `<agent>_cov.svh` is emitted with the agent and
 * listed under it. `classify` reads the collector's own state off that one file.
 */
export function ownerToNodeId(owner: string): string | null {
  if (owner.startsWith("agent:")) return owner;
  if (owner.startsWith("scoreboard:")) return "sb:" + owner.slice("scoreboard:".length);
  if (owner === "probes") return "probes";
  if (owner.startsWith("vseq:")) return "vsqr";
  if (owner.startsWith("test:")) return owner; // the frame at the testbench level (D37)
  return null;
}

/**
 * The set of element ids that are NOT fully generated — any owned file whose
 * `exists` flag is false. Owners with no decoratable node (see `ownerToNodeId`)
 * are ignored; several vseq owners collapse onto the single `vsqr` node.
 */
export interface ElementStates {
  /** declared in the EDITOR but not yet in the config on disk — a crash loses it.
   *  Badge ●, the mark VS Code itself uses for an unsaved document. */
  unsaved: Set<string>;
  /** on disk, but with no generated file behind it. Badge U — git's "untracked":
   *  it exists, and the tool has no record of it. */
  missing: Set<string>;
  /** a generation would change its files: the code is behind what the config now
   *  says (or a generated part was edited by hand). Badge M, git's "modified". */
  stale: Set<string>;
}

/**
 * Classify each decoratable element as `missing` (some owned file absent),
 * `stale` (all present, but a generation would change one) or
 * up-to-date (in neither set). Missing wins when several owners collapse onto one
 * node (vseq → vsqr).
 *
 * `declared` lists the OWNERS the in-memory config declares (see `declaredElements`).
 * `present` is the set of filenames that exist in the output dir. `changed` is what
 * the GENERATOR says a run would change there (`changedFiles`, from `quick-uvm
 * status`): the files on disk against the files of the saved configuration. Until
 * Dec 2026 the extension remembered the configuration's hash at each of its own
 * generations instead, and an element with no record was silently not `stale` — a
 * bench generated in a terminal, on another computer or before the record existed
 * never got a badge, and nothing said why (the validation: four rounds of "I
 * changed it, I saved it, no badge"). It also marked every element for any edit;
 * this marks the ones whose files change.
 *
 * The files no box owns (packages, filelists, tests, tb_top) are the ENVIRONMENT's:
 * the id `env`, so an edit of a test alone is not without a trace.
 *
 * The blocks INSIDE an agent (`agent:x:u.driver`) and its collector have the state of
 * their own files: an edited sequence marks the sequencer it runs on, not the driver
 * and the monitor (the validation asked why). `sequences` are the library sequences'
 * `<agent>/<name>` (`librarySequenceKeys`). What belongs to no block — the interface,
 * the item, the agent class — marks the agent alone.
 */
export function classify(
  manifest: Manifest,
  present: ReadonlySet<string>,
  changed: ReadonlySet<string>,
  declared: readonly string[] = [],
  sequences: ReadonlySet<string> = new Set()
): ElementStates {
  const unsaved = new Set<string>();
  const missing = new Set<string>();
  const stale = new Set<string>();
  // tracked at OWNER level, not node level: several vseq owners collapse onto the one
  // `vsqr` node, so asking "does the node exist?" would miss a SECOND vseq added to a
  // bench that already has one — the node is known, the new owner is not.
  const knownOwners = new Set<string>();
  for (const el of manifest.elements) {
    const nodeId = ownerToNodeId(el.owner);
    const files = el.files.map((f) => f.file);
    if (nodeId === null) {
      // nothing generated at all is every element's own `missing`; a file short in
      // a bench that exists is one the next run adds
      if (present.size && files.some((f) => !present.has(f) || changed.has(f))) {
        stale.add("env");
      }
      continue;
    }
    knownOwners.add(el.owner);
    if (files.some((f) => !present.has(f))) {
      missing.add(nodeId);
      continue;
    }
    if (files.some((f) => changed.has(f))) {
      stale.add(nodeId);
    }
  }
  // An element the CONFIG declares but the manifest has never heard of is UNSAVED:
  // the tree is built from the in-memory document, while `quick-uvm manifest` reads
  // the file from DISK, so between an edit and its save the manifest cannot know it
  // exists. That is a state of its own — the code is not merely ungenerated, the
  // declaration itself would be lost in a crash.
  for (const owner of declared) {
    const nodeId = ownerToNodeId(owner);
    if (nodeId !== null && !knownOwners.has(owner)) {
      unsaved.add(nodeId);
    }
  }
  for (const el of manifest.elements) {
    if (!el.owner.startsWith("agent:")) continue;
    const name = el.owner.slice("agent:".length);
    for (const { file } of el.files) {
      const part = agentPart(name, file, sequences);
      if (part && !present.has(file)) {
        missing.add(part);
      } else if (part && changed.has(file)) {
        stale.add(part);
      }
    }
  }
  for (const id of [...unsaved]) {
    if (id.startsWith("agent:")) {
      unsaved.add(`cov:${id.slice("agent:".length)}`);
      for (const unit of ["sequencer", "driver", "monitor"]) {
        unsaved.add(`${id}:u.${unit}`);
      }
    }
  }
  // precedence, most urgent first: unsaved > missing > stale. They collapse onto one
  // node (all vseqs share `vsqr`), so a node in two sets shows the more urgent one.
  for (const id of unsaved) {
    missing.delete(id);
    stale.delete(id);
  }
  for (const id of missing) {
    stale.delete(id);
  }
  return { unsaved, missing, stale };
}

/** the diagram's block that one of an agent's files is about; null = the whole agent */
function agentPart(agent: string, file: string, sequences: ReadonlySet<string>): string | null {
  const stem = file.replace(/^.*[\\/]/, "").replace(/\.svh$/, "");
  if (stem === `${agent}_cov`) {
    return `cov:${agent}`;
  }
  if (stem === `${agent}_driver` || stem === `${agent}_monitor`) {
    return `agent:${agent}:u.${stem.slice(agent.length + 1)}`;
  }
  return stem === `${agent}_sequencer` || stem === `${agent}_seq` || sequences.has(`${agent}/${stem}`)
    ? `agent:${agent}:u.sequencer`
    : null;
}

/** `<agent>/<sequence>` for every library sequence (for `classify`) */
export function librarySequenceKeys(cfg: QuvmConfig): Set<string> {
  const agents: unknown = cfg.agents;
  return new Set(
    (Array.isArray(agents) ? agents : []).flatMap((a: { name?: unknown } | null) =>
      sequencesOf(a).map((s) => `${String(a?.name)}/${String(s.name)}`)
    )
  );
}

/**
 * The files `quick-uvm status` says the next generation would CHANGE. Its output is
 * a file name indented by two spaces, then one `- note` per finding. What the user
 * wrote in a marked section is reported too and is NOT a difference to act on — the
 * next run keeps it — and neither is the user's own design in the stub's place.
 */
export function changedFiles(statusOutput: string): Set<string> {
  const out = new Set<string>();
  let file: string | null = null;
  for (const line of statusOutput.split(/\r?\n/)) {
    const note = /^\s+- (.*)$/.exec(line);
    if (!note) {
      file = /^ {2}(\S.*)$/.exec(line)?.[1].trim() ?? null;
    } else if (
      file &&
      /regen will overwrite|regen will refresh|content has changed since|will be LOST/.test(note[1])
    ) {
      out.add(file);
    }
  }
  return out;
}

/** one entry of `quick-uvm describe`'s `status.files`: what `status` prints, as data */
export interface StatusFile {
  file: string;
  state: string;
  /** for the state `differs` */
  found?: {
    orphaned?: string[];
    stale?: string[];
    refreshable?: string[];
    emptied?: string[];
    structure_changed?: boolean;
    wrong_line_ends?: boolean;
  };
  /** for the state `unreadable`: why */
  error?: string;
}

/** `changedFiles` of an answer that is data: the same files for the same bench
 *  (scenario 28 of `test:e2e` compares the two) */
export function changedEntries(files: readonly StatusFile[]): Set<string> {
  return new Set(
    files
      .filter(({ found: f }) =>
        Boolean(
          f &&
            (f.structure_changed ||
              f.wrong_line_ends ||
              [f.orphaned, f.stale, f.refreshable, f.emptied].some((names) => names?.length))
        )
      )
      .map((f) => f.file)
  );
}

/**
 * Files of OTHER elements that a run of one element's (`scope`) would leave wrong, in a
 * bench that then does not compile: the ones that are not there, and the ones older
 * than the configuration when a shared file is to change too — `tb_top` was written
 * with a port that the other agent's interface did not have. While no shared file
 * changes, the others stay as good as they were: an edit by hand outside the marked
 * sections is a "change" as well, and is no reason to write the file over.
 */
export function leftBehind(
  manifest: Manifest,
  scope: ReadonlySet<string>,
  present: ReadonlySet<string>,
  changed: ReadonlySet<string>
): string[] {
  const shared = manifest.elements.some(
    (e) => e.owner === "aggregate" && e.files.some((f) => changed.has(f.file) || !present.has(f.file))
  );
  return manifest.elements
    .flatMap((e) => e.files.map((f) => f.file))
    .filter((f) => !scope.has(f) && (!present.has(f) || (shared && changed.has(f))));
}

export type GenKind = "unsaved" | "missing" | "stale";

/**
 * What a BOX of the verification diagram shows of these states, on whichever level
 * it is drawn. The states are kept per element (`agent:x`, `sb:x`, …), and only the
 * Env level draws those elements themselves: the level above has one box for all of
 * them, the level below the parts of one. Without this the two were bare, and a
 * click on an agent in Verification Hierarchy — which opens its inside — took the
 * user from the badge to a level where there was none (validation, Dec 2026).
 * `subject` = whose state it is: the element's id, or `env` for the most urgent one
 * in the environment; null = nothing to show.
 */
export function boxGenState(
  boxId: string,
  focus: string,
  states: { [K in GenKind]: ReadonlySet<string> }
): { kind: GenKind; subject: string } | null {
  const kinds: GenKind[] = ["unsaved", "missing", "stale"]; // most urgent first
  if (boxId === "env") {
    // a test is not in the environment: its frame has its own badge
    const kind = kinds.find((k) => [...states[k]].some((id) => !id.startsWith("test:")));
    return kind ? { kind, subject: "env" } : null;
  }
  const subject =
    boxId.startsWith("u.") && focus.startsWith("agent:")
      ? `${focus}:${boxId}`
      : boxId.startsWith("xsb:")
        ? `sb:${boxId.slice("xsb:".length)}`
        : boxId;
  const kind = kinds.find((k) => states[k].has(subject));
  return kind ? { kind, subject } : null;
}

/**
 * A composition's manifest lists its tests' files under `aggregate`; a flat bench's
 * gives each its owner. Given one here, so that a test's badge, its lens and
 * "Regenerate This Item" are its own on both (D37).
 */
export function withTestOwners(manifest: Manifest, tests: readonly string[]): Manifest {
  const mine = new Map(tests.map((t) => [`${t}.svh`, `test:${t}`]));
  const elements = manifest.elements.flatMap((e) => {
    if (e.owner !== "aggregate") {
      return [e];
    }
    const own = e.files.filter((x) => mine.has(x.file));
    return [
      { ...e, files: e.files.filter((x) => !mine.has(x.file)) },
      ...own.map((x) => ({ ...e, owner: mine.get(x.file) as string, files: [x] })),
    ];
  });
  return { ...manifest, elements };
}

/**
 * The manifest OWNERS the in-memory config declares — the same vocabulary the
 * manifest speaks (`agent:x`, `scoreboard:x`, `vseq:x`, `probes`), NOT node ids, so
 * `classify` can spot an owner the manifest has never seen even when its node
 * already exists (a second vseq on a bench that already has one).
 *
 * The conditions mirror `tbtree-build` exactly, so a node the tree draws and this
 * list disagree about nothing — a mismatch would either badge a row that does not
 * exist or leave a new one bare.
 */
export function declaredElements(cfg: QuvmConfig): string[] {
  const out: string[] = [];
  // A composition's own (boundary) agents are no owner in the manifest — their
  // files are under `aggregate` — and an agent consumed by reference has no file
  // in this bench at all: declared here, both were ● ("not saved") for ever
  // (probed on quick-uvm 1.3.0 and 1.4.0).
  const composed = Array.isArray(cfg.subenvs) && cfg.subenvs.length > 0;
  for (const a of cfg.agents ?? []) {
    if (a.name && !composed && (a.from_vip === undefined || a.from_vip === null)) {
      out.push(`agent:${a.name}`);
    }
  }
  for (const s of cfg.analysis?.scoreboards ?? []) {
    // an unnamed scoreboard is the default `sbd` (the same fallback the tree uses)
    out.push(`scoreboard:${s.name ?? "sbd"}`);
  }
  if (cfg.probes?.length) {
    out.push("probes");
  }
  // the vsqr node exists when any agent is COORDINATED: either an explicit virtual
  // sequence names it, or the auto vseq kicks in at >= 2 active agents
  const named = (cfg.agents ?? []).filter((a) => a.name);
  const vseqs = (cfg.virtual_sequences ?? []).filter((v) => v.name);
  const coordinated = vseqs.length
    ? vseqs.some((v) =>
        (v.body ?? []).some(
          (s) => s.agent && named.some((a) => a.name === s.agent)
        )
      )
    : cfg.auto_virtual_sequences !== false &&
      named.filter((a) => a.active !== false).length >= 2;
  if (named.length || composed) {
    out.push(...testsOf(cfg).map((t) => `test:${t.name}`));
  }
  if (composed) {
    // a composition's own `<top>_vseq` is under `aggregate`; a declared virtual
    // sequence is an owner of its own
    for (const v of vseqs) {
      out.push(`vseq:${v.name}`);
    }
    return out;
  }
  if (coordinated) {
    // every declared vseq is its own owner; an auto vseq has none to name, so the
    // node itself stands in (it is unknown to the manifest until generated)
    for (const v of vseqs) {
      out.push(`vseq:${v.name}`);
    }
    // the automatic one is the owner `vseq:<dut>_vseq` (it was declared as
    // `vseq:auto`, which no manifest says: the vsqr's ● never went away)
    if (!vseqs.length && cfg.dut?.name) {
      out.push(`vseq:${cfg.dut.name}_vseq`);
    }
  }
  return out;
}

/**
 * docs/07 line 2 — the output files to regenerate for one element (`agent:cmd`,
 * `sb:sbd`, `probes`, `vsqr`): its OWN files plus the `aggregate` co-regen set.
 * Appending the aggregates always is the safe default — any structural change
 * (add/remove/rename) needs them, and they are a handful of cheap files. Returns
 * `null` if the element maps to no owner in the manifest (nothing to generate).
 */
export function scopedFilesFor(manifest: Manifest, nodeId: string): string[] | null {
  const own = new Set<string>();
  const aggregate: string[] = [];
  let found = false;
  for (const el of manifest.elements) {
    const files = el.files.map((f) => f.file);
    if (el.owner === "aggregate") {
      aggregate.push(...files);
    } else if (ownerToNodeId(el.owner) === nodeId) {
      found = true;
      for (const f of files) {
        own.add(f);
      }
    }
  }
  return found ? [...own, ...aggregate] : null;
}

/**
 * docs/08 R15 — the files an element OWNS in the generated bench (not the
 * aggregates), with their on-disk flags: what the "what will this generate"
 * card lists. The diagram's ids that the manifest does not own directly are
 * mapped onto the owner that does: an agent's internals (`agent:<a>:u.driver`
 * — the agent's files, narrowed to `_driver`), its coverage collector
 * (`cov:<a>` — `<a>_cov.svh`, emitted under the agent, docs/07), a cross-block
 * scoreboard (`xsb:<n>` — the generator's owner is `scoreboard:<n>` either way).
 * Empty when nothing owns files for it.
 */
export function ownedFilesFor(
  manifest: Manifest,
  nodeId: string
): { file: string; exists: boolean }[] {
  let target = nodeId;
  let narrow: string | null = null;
  const internal = /^(agent:[^:]+):u\.([a-z_]+)$/.exec(nodeId);
  if (internal) {
    target = internal[1];
    narrow = `_${internal[2]}.`;
  } else if (nodeId.startsWith("cov:")) {
    target = `agent:${nodeId.slice("cov:".length)}`;
    narrow = "_cov.";
  } else if (nodeId.startsWith("xsb:")) {
    target = `sb:${nodeId.slice("xsb:".length)}`;
  }
  const out: { file: string; exists: boolean }[] = [];
  for (const el of manifest.elements) {
    if (el.owner !== "aggregate" && ownerToNodeId(el.owner) === target) {
      out.push(...el.files.map((f) => ({ file: f.file, exists: f.exists })));
    }
  }
  if (narrow) {
    const n = narrow;
    const sub = out.filter((f) => f.file.includes(n));
    return sub.length ? sub : out; // an unexpected naming: the agent's files, not nothing
  }
  return out;
}

/**
 * Where the configuration of an element is written: the file, and the marked section
 * of it that is the user's. An agent and the environment DECLARE fields in their
 * class; a test CHANGES them, once they exist and before the environment is built.
 * `null` for anything else, and while no generated file has that name (the element is
 * not saved yet; a VIP's agent has its class in the VIP's folder).
 *
 * The environment's file has the bench's name, which is not always `dut.name` (a
 * selftest has none), and a composition has its blocks' files too: the name is the
 * base test's, which every bench with an environment has once.
 */
export function configurationFile(
  manifest: Manifest,
  nodeId: string
): { file: string; section: string } | null {
  const [, kind, name] = /^(agent|test):([^:]+)$/.exec(nodeId) ?? [];
  const bench = () =>
    manifest.elements
      .filter((el) => el.owner === "aggregate")
      .flatMap((el) => el.files)
      .map((f) => /^(.+)_base_test\.svh$/.exec(f.file)?.[1])
      .find(Boolean);
  const file =
    nodeId === "env" ? `${bench()}_env_cfg.svh`
    : kind === "agent" ? `${name}_cfg.svh`
    : kind === "test" ? `${name}.svh`
    : null;
  return file && manifest.elements.some((el) => el.files.some((f) => f.file === file))
    ? { file, section: kind === "test" ? "config_additional" : "config_var_additional" }
    : null;
}

/** The first line inside a marked section (0-based) and whether nothing is written
 *  there; `null` when the file has no such section. */
export function sectionStart(text: string, section: string): { line: number; empty: boolean } | null {
  const lines = text.split(/\r?\n/);
  const mark = (edge: string) =>
    lines.findIndex((l) => new RegExp(`^\\s*// pragma quickuvm custom ${section} ${edge}\\s*$`).test(l));
  const begin = mark("begin");
  const end = mark("end");
  return begin < 0 || end < begin
    ? null
    : { line: begin + 1, empty: lines.slice(begin + 1, end).every((l) => !l.trim()) };
}

/**
 * docs/07 line 2 (2.3) — the representative source file to OPEN for an element:
 * the agent class / scoreboard / probe interface / virtual sequencer, chosen by
 * suffix from the element's own files (falling back to the first). `null` if the
 * element owns no files. The aggregate files are never a "primary".
 */
export function primaryFile(manifest: Manifest, nodeId: string): string | null {
  const own: string[] = [];
  for (const el of manifest.elements) {
    if (el.owner !== "aggregate" && ownerToNodeId(el.owner) === nodeId) {
      own.push(...el.files.map((f) => f.file));
    }
  }
  if (own.length === 0) {
    return null;
  }
  const suffix = nodeId.startsWith("agent:")
    ? "_agent.svh"
    : nodeId.startsWith("sb:")
      ? "_scoreboard.svh"
      : nodeId === "probes"
        ? "_probe_if.sv"
        : nodeId === "vsqr"
          ? "_virtual_sequencer.svh"
          : "";
  return (suffix && own.find((f) => f.endsWith(suffix))) || own[0];
}
