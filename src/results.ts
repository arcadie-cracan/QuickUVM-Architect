// Simulation results projected onto the verification view (docs/08 R25) — the
// PURE half: parsing what a regression leaves on disk and attributing it to the
// elements of the bench. No `vscode`, no file access (the host reads the files;
// `src/results-service.ts`), and NO simulator: results come from files, never
// from a process.
//
// The layout is the one QuickUVM's generated Makefile writes (probed on
// quick-uvm 1.1.0 and run on Xcelium 25.09 — the fixtures under
// scripts/fixtures/results/ are those runs):
//
//   <out>/runs/<test>.<seed>/status     PASS | FAIL   (written AFTER the run)
//   <out>/runs/<test>.<seed>/test.txt, seed.txt
//   <out>/runs/<test>.<seed>/sim.log    the simulator's log
//   <out>/cov/summary.txt               imc's text summary of the merged coverage
//
// A UVM report line names the component that raised it by its hierarchical
// path, and the generator's instance names follow from the configuration, so a
// report is attributed by PATH first — never by a pattern on its message. The
// names are the generator's, probed per mode (see `elementOfPath`); a path this
// module does not recognise falls back to the OWNER of the report's source file
// (the generation manifest) and only then to the environment. A report is
// never dropped.
//
// Tested in `npm run test:results`.

export type Severity = "info" | "warning" | "error" | "fatal";

const RANK: Readonly<Record<Severity, number>> = { info: 0, warning: 1, error: 2, fatal: 3 };

/** the reports of one KIND in a log — same severity, reporter, id and source
 *  line — folded while parsing: a log of a hundred thousand mismatches is a
 *  handful of these, and nothing of the log's text is kept alive by them */
export interface UvmReport {
  severity: Severity;
  /** the source file of the reporting macro, as the simulator printed it */
  file: string | null;
  line: number | null;
  /** simulation time of the FIRST one, in the log's own unit */
  time: number | null;
  /** the reporter's full hierarchical name: `uvm_test_top.e.pkt_sb.cmp` */
  path: string;
  id: string;
  /** the FIRST message of the kind (the others differ in their data) */
  message: string;
  count: number;
}

/** one field of `knobs:` as the run printed it: its value is not the default, or it
 *  was given on the command line */
export interface FieldValue {
  /** `host.idle_cycles`, `env.expect_error`, `test.bursts` */
  address: string;
  /** as printed; an agent with copies prints one value for each, a space between */
  value: string;
  /** the default as compiled, printed on the same line */
  dflt: string;
  /** how many times the command line gave it: 0 = the bench set it (the test, or
   *  code), more than 1 = the first one counted */
  given: number;
}

/**
 * The configuration fields ONE run was built with, as its log says it at time 0: the first
 * time it prints them, which is what the environment was built with. Code that changes a
 * field later is not in the log, or is a later print, which is not read. null wherever this is expected: the log
 * has no such line, which says NOTHING about the values, and never "all defaults".
 */
export interface RunFields {
  /** not at the default, or given on the command line; in the order printed */
  values: FieldValue[];
  /** how many others are at their default */
  atDefault: number;
  /** fields may be missing: the log stops among these lines, or right after them, or
   *  one of them could not be read */
  cut?: true;
  /** WHICH fields were read, as a short mark: two logs with as many may have others (a
   *  line that cannot be read, a field renamed between two runs) */
  read: string;
  /** fields beyond `MAX_FIELDS`: printed, not kept */
  more?: number;
}

/** a short mark of a set of names (FNV-1a) */
function markOf(names: readonly string[]): string {
  let h = 0x811c9dc5;
  for (const c of [...names].sort().join("\0")) {
    h = Math.imul(h ^ (c.codePointAt(0) as number), 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export interface SimLog {
  /** the kinds of report of severity WARNING and above (INFOs are only counted) */
  reports: UvmReport[];
  /** the report server's own totals; null when the log has no COMPLETE summary
   *  (a crash, a run still going, a block cut short) */
  counts: Record<Severity, number> | null;
  /** the simulator reached `$finish` */
  finished: boolean;
  /** the coverage scope the run was started with (`-covscope <dut>`): the DUT
   *  the results belong to; null when the run had no coverage */
  scope: string | null;
  /** reports of kinds beyond `MAX_KINDS`: parsed, not kept */
  dropped: number;
  /** the configuration fields the environment was built with; null = not in this log */
  fields: RunFields | null;
}

const SEVERITY: Readonly<Record<string, Severity>> = {
  UVM_INFO: "info",
  UVM_WARNING: "warning",
  UVM_ERROR: "error",
  UVM_FATAL: "fatal",
};

// UVM_ERROR ../tb/x_comparator.svh(84) @ 65: uvm_test_top.e.pkt_sb.cmp [SB_NOEXP] text
// UVM_INFO @ 0: reporter [RNTST] Running test x...
// (an id may hold one level of brackets: `[a[0]]`)
const REPORT_RE =
  /^(UVM_(?:INFO|WARNING|ERROR|FATAL)) (?:(\S.*?)\((\d+)\) )?@ (\d+)[^:]*: (\S+) \[((?:[^[\]]|\[[^[\]]*\])*)\] ?(.*)$/;
// ** Report counts by severity / UVM_ERROR :  102
const COUNT_RE = /^(UVM_(?:INFO|WARNING|ERROR|FATAL)) :\s*(\d+)\s*$/;
const SCOPE_RE = /^\s*-covscope\s+(\S+)/;

// The generated `<dut>_plusargs.svh` prints one INFO for each field (`line()` of quick-uvm's
// plusargs.svh.j2). A message of the user's with the id KNOB comes from another file, or
// has another form, and is not read.
//   [KNOB] test.bursts = 3 (default 0, from the command line: the first of 2)
const FIELD_FILE_RE = /(?:^|[\\/])\w+_plusargs\.svh$/;
const FIELD_RE =
  /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+) = ([-\w ]*) \(default (-?\w+)(, from the command line(?:: the first of (\d+))?)?\)$/;

/** such a line, whole or not: what it says of a field may be lost */
const FIELD_LINE_RE = /_plusargs\.svh\(\d+\) @(?! 0*\.?0*[1-9])|^[^@]*\[KNOB\] .*\(default /;
/** a report at time 0 (`0`, `0.000ns`) */
const AT_ZERO_RE = / @ 0+(?:\.0*)?(?![\d.])[^:]*: /;

/** fields kept per log: far more than a bench has */
const MAX_FIELDS = 2000;

/** whether a value differs from the default: for copies, the value of any of them */
const differs = (v: FieldValue): boolean => v.value.split(" ").some((one) => one !== v.dflt);

/** distinct kinds kept per log; a log with more is pathological and is counted */
const MAX_KINDS = 2000;

/**
 * A copy of a string that shares no storage with its source. A regex capture
 * is a SLICE of the line, which is a slice of the whole log: keeping one
 * capture kept megabytes alive (measured: one warning retained its 8 MB log).
 */
const own = (s: string): string => (s.length ? Array.from(s).join("") : s);

/**
 * Reads a simulation log. Only what the UVM report server prints is trusted:
 * the report lines, its "Report counts by severity" block, and the `$finish`
 * line. (The "caught UVM_ERROR" numbers of the report CATCHER are not errors —
 * they are 0 on a failing run — and are never read.) A report line is a report
 * even when its text mentions `$finish`.
 */
export function parseSimLog(text: string): SimLog {
  const out: SimLog = {
    reports: [], counts: null, finished: false, scope: null, dropped: 0, fields: null,
  };
  const kinds = new Map<string, UvmReport>();
  const fields = new Map<string, FieldValue | null>(); // null = at its default
  let more = 0;
  // They are printed together. That they are all there is known from a whole report (or
  // the summary, or the end of the simulation) after them: another program may still
  // write to a log that was cut, as a launcher does with its `End time:`
  let open = false;
  let broken = false; // one of the lines could not be read
  let block: Partial<Record<Severity, number>> | null = null;
  const closeBlock = (): void => {
    // a block cut short (the log ends inside it) is not a summary: pre-zeroed
    // counts would read as "no errors"
    if (block && block.error !== undefined && block.fatal !== undefined) {
      out.counts = {
        info: block.info ?? 0,
        warning: block.warning ?? 0,
        error: block.error,
        fatal: block.fatal,
      };
    }
    block = null;
  };
  for (const raw of text.split(/\r?\n/)) {
    // Questa prefixes transcript lines with "# "
    const line = (raw.startsWith("# ") ? raw.slice(2) : raw).trimEnd();
    if (line.startsWith("** Report counts by severity")) {
      block = {};
      open = false;
      out.counts = null; // a later summary (a restart) replaces an earlier one
      continue;
    }
    if (block) {
      const c = COUNT_RE.exec(line);
      if (c) {
        block[SEVERITY[c[1]]] = Number(c[2]);
        continue;
      }
      closeBlock();
    }
    const m = REPORT_RE.exec(line);
    if (!m) {
      if (line.includes("Simulation complete via $finish")) {
        out.finished = true;
        open = false;
      } else if (FIELD_LINE_RE.test(line) || (open && line.startsWith("UVM_"))) {
        broken = true;
      } else if (out.scope === null) {
        const s = SCOPE_RE.exec(line);
        if (s) {
          out.scope = own(s[1]);
        }
      }
      continue;
    }
    const severity = SEVERITY[m[1]];
    const printed = severity === "info" && m[6] === "KNOB" && !!m[2] && FIELD_FILE_RE.test(m[2]);
    if (!printed) {
      open = false;
    }
    if (severity === "info") {
      if (m[6] === "RNTST") {
        // a simulation begins (again, in one log): its own values are the ones
        fields.clear();
        more = 0;
        broken = false;
      }
      const now = printed && AT_ZERO_RE.test(line);
      // (a simulator may pad a text with NULs)
      const f = now ? FIELD_RE.exec(m[7].replace(/\0/g, "")) : null;
      if (now && !f) {
        broken = true;
      }
      if (f) {
        open = true;
        const v = { address: f[1], value: f[2], dflt: f[3], given: f[4] ? Number(f[5] ?? 1) : 0 };
        if (fields.has(v.address)) {
          // printed again: the environment was built with what was printed first
        } else if (fields.size < MAX_FIELDS) {
          fields.set(
            v.address,
            v.given || differs(v)
              ? { ...v, address: own(v.address), value: own(v.value), dflt: own(v.dflt) }
              : null
          );
        } else {
          more++;
        }
      }
      continue;
    }
    const key = `${severity}\0${m[5]}\0${m[6]}\0${m[2] ?? ""}\0${m[3] ?? ""}`;
    const seen = kinds.get(key);
    if (seen) {
      seen.count++;
    } else if (kinds.size < MAX_KINDS) {
      kinds.set(own(key), {
        severity,
        file: m[2] ? own(m[2]) : null,
        line: m[3] ? Number(m[3]) : null,
        time: Number(m[4]),
        path: own(m[5]),
        id: own(m[6]),
        message: own(m[7]),
        count: 1,
      });
    } else {
      out.dropped++;
    }
  }
  closeBlock();
  out.reports = [...kinds.values()];
  if (fields.size) {
    const values = [...fields.values()].filter((v): v is FieldValue => v !== null);
    out.fields = {
      values,
      atDefault: fields.size - values.length,
      ...(open || broken ? { cut: true as const } : {}),
      read: markOf([...fields.keys()]),
      ...(more ? { more } : {}),
    };
  }
  return out;
}

export type Verdict = "PASS" | "FAIL" | "UNKNOWN";

/**
 * The verdict of a COMPLETE log by the generated Makefile's own rule:
 * `$finish` was reached AND the severity block counts no error and no fatal.
 * A log without a complete block is a FAIL, never a pass. (Not used for a run
 * without a `status` file — see `runResult`.)
 */
export function verdictOf(log: SimLog): Verdict {
  return log.finished && log.counts && log.counts.error === 0 && log.counts.fatal === 0
    ? "PASS"
    : "FAIL";
}

export interface RunResult {
  /** what the run is CALLED: its folder without the seed. `regress.runs` gives a
   *  test several runs, each with a name of its own (`slow.1`, `fast.1`), and
   *  `test` is then the same for all of them; without it, it is the test */
  run: string;
  test: string;
  seed: string;
  status: Verdict;
  counts: Record<Severity, number>;
  reports: UvmReport[];
  scope: string | null;
  /** warnings / errors / fatals the report server counted that are not in
   *  `reports` (a line format this parser does not know, or kinds beyond the
   *  cap): they exist, and are not on any block */
  missed: number;
  /** the configuration fields THIS run was built with (the runs of one test differ);
   *  null = its log does not say */
  fields: RunFields | null;
}

/** a run as it is shown: its name, with its seed when it has one */
const runTag = (r: { run: string; seed: string }): string =>
  r.seed ? `${r.run}.${r.seed}` : r.run;

/**
 * One run from the files of its directory (`<run or test>.<seed>`). The verdict is the
 * `status` file's and nothing else's: the Makefile writes it AFTER the
 * simulator exits, so a run without one is in flight (or was killed) — UNKNOWN,
 * exactly as the Makefile's own summary skips it. Judging its half-written log
 * would report a running regression as failing. The counts are the report
 * server's when the log has them, otherwise what was parsed.
 */
export function runResult(
  dir: string,
  files: { status?: string; test?: string; seed?: string; log?: string }
): RunResult {
  const dot = dir.lastIndexOf(".");
  const log = files.log !== undefined ? parseSimLog(files.log) : null;
  const said = files.status?.trim().toUpperCase();
  const parsed: Record<Severity, number> = { info: 0, warning: 0, error: 0, fatal: 0 };
  for (const r of log?.reports ?? []) {
    parsed[r.severity] += r.count;
  }
  const counts = log?.counts ?? parsed;
  const kept = parsed.warning + parsed.error + parsed.fatal;
  const run = dot > 0 ? dir.slice(0, dot) : dir;
  return {
    run,
    test: files.test?.trim() || run,
    seed: files.seed?.trim() || (dot > 0 ? dir.slice(dot + 1) : ""),
    status: said === "PASS" || said === "FAIL" ? said : "UNKNOWN",
    counts,
    reports: log?.reports ?? [],
    scope: log?.scope ?? null,
    missed: log?.counts
      ? Math.max(0, counts.warning + counts.error + counts.fatal - kept)
      : log?.dropped ?? 0,
    fields: log?.fields ?? null,
  };
}

// ------------------------------------------------------------- attribution

/** what the attribution needs to know of a bench, from its configuration */
export interface BenchNames {
  /** the DUT module: what a run's coverage scope must say */
  dut?: string | null;
  agents: readonly string[];
  /** the scoreboards by INSTANCE name: a named one is its name; an unnamed
   *  declared one and the one implicit mode infers are `sbd` */
  scoreboards: readonly string[];
  subenvs: readonly string[];
  /** implicit mode (no `analysis:`): the agent whose collector is the single
   *  instance `cov` (a declared collector is `<agent>_cov_h`) */
  implicitCoverage?: string | null;
  /** a bench whose ONE agent is replicated (`replicas`) or instantiated
   *  (`instances`): its agent instances are `<handle>_agnt`, its scoreboards
   *  `<handle>_sb` — quick-uvm allows these only on a sole-agent bench */
  soleAgent?: string | null;
  hasProbes?: boolean;
  /** the configuration declares fields (`knobs:`), a composed block's or a VIP's
   *  included: a run that prints none is then said to be unknown */
  hasFields?: boolean;
}

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const nameOf = (v: unknown): string | null => {
  const n = v !== null && typeof v === "object" ? (v as { name?: unknown }).name : undefined;
  return typeof n === "string" && n ? n : null;
};

/**
 * The names of a bench from its (live, possibly half-typed) configuration and
 * the components quick-uvm infers. Defensive by construction: `agents: foo`, a
 * bare `-` entry, `analysis: {scoreboards: 5}` yield fewer names, never a throw
 * — this runs on every edit.
 */
export function benchNames(
  config: unknown,
  inferred: readonly { kind: string; name?: string; source?: string }[] = []
): BenchNames {
  const cfg = (config !== null && typeof config === "object" ? config : {}) as Record<string, unknown>;
  const agentEntries = arr<Record<string, unknown>>(cfg.agents).filter(
    (a) => a !== null && typeof a === "object"
  );
  const agents = agentEntries.map(nameOf).filter((n): n is string => n !== null);
  const analysis = cfg.analysis;
  const declared = analysis !== null && typeof analysis === "object";
  const sbs = declared ? arr<unknown>((analysis as Record<string, unknown>).scoreboards) : [];
  const scoreboards = new Set<string>();
  for (const sb of sbs) {
    if (sb !== null && typeof sb === "object") {
      scoreboards.add(nameOf(sb) ?? "sbd");
    }
  }
  let implicitCoverage: string | null = null;
  for (const c of inferred) {
    if (c.kind === "scoreboard" && c.name) {
      scoreboards.add(c.name);
    } else if (c.kind === "coverage" && c.name) {
      implicitCoverage = c.name;
    }
  }
  const sole = agentEntries.length === 1 ? agentEntries[0] : null;
  const multiplied =
    sole !== null &&
    ((typeof sole.replicas === "number" && sole.replicas > 1) || arr(sole.instances).length > 0);
  const dut = cfg.dut;
  return {
    dut: nameOf(dut),
    agents,
    scoreboards: [...scoreboards],
    subenvs: arr<unknown>(cfg.subenvs).map(nameOf).filter((n): n is string => n !== null),
    implicitCoverage,
    soleAgent: multiplied ? nameOf(sole) : null,
    hasProbes: arr(cfg.probes).length > 0,
  };
}

/** the units of an agent the generator instantiates, by instance name */
const UNIT: Readonly<Record<string, string>> = {
  drv: "u.driver",
  mon: "u.monitor",
  sqr: "u.sequencer",
};

/**
 * The verification-view node a reporter's path belongs to, as ids of the
 * diagram: `agent:<a>` (with `unit` for a unit inside it), `sb:<name>`,
 * `cov:<agent>`, `vsqr`, `probes`, `sub:<name>`, `env` for the environment or
 * the test themselves. null when the path is not under the test (the
 * `reporter` pseudo-component). `exact: false` = "somewhere under the env, in
 * an instance this function does not know": the caller tries the report's
 * source file before settling on the env.
 *
 * The path is `uvm_test_top.<env instance>.<component>[.<unit>…]`; the env's
 * instance name is not assumed (`e` today), only its position. A sequence
 * reports through its sequencer as `…sqr@@<sequence>`: the `@@` tail is not
 * part of the instance. The instance names, as quick-uvm 1.1.0 generates them:
 *
 *   <agent>_agnt[.drv|.mon|.sqr]   an agent and its units
 *   <handle>_agnt, <handle>_sb     a sole agent's replicas (`cmd_0`) / instances
 *   <scoreboard name>, `sbd`       a named scoreboard; an unnamed or inferred one
 *   <agent>_cov_h, `cov`           a declared collector; the implicit mode's
 *   vsqr, probe_mon, <subenv>      the virtual sequencer, the probes, a sub-env
 */
export function elementOfPath(
  path: string,
  names: BenchNames
): { id: string; unit: string | null; exact: boolean } | null {
  const segs = path.split(".").map((s) => s.split("@@")[0]);
  if (segs[0] !== "uvm_test_top") {
    return null;
  }
  if (segs.length <= 2) {
    return { id: "env", unit: null, exact: true }; // the test, or the environment itself
  }
  const inst = segs[2];
  const hit = (id: string, unit: string | null = null) => ({ id, unit, exact: true });
  if (inst.endsWith("_agnt")) {
    const base = inst.slice(0, -"_agnt".length);
    const agent = names.agents.includes(base) ? base : names.soleAgent ?? null;
    if (agent) {
      return hit(`agent:${agent}`, segs[3] ? UNIT[segs[3]] ?? null : null);
    }
  }
  if (inst.endsWith("_cov_h")) {
    const agent = inst.slice(0, -"_cov_h".length);
    if (names.agents.includes(agent)) {
      return hit(`cov:${agent}`);
    }
  }
  if (inst === "cov" && names.implicitCoverage) {
    return hit(`cov:${names.implicitCoverage}`);
  }
  if (names.scoreboards.includes(inst)) {
    return hit(`sb:${inst}`);
  }
  if (inst.endsWith("_sb") && names.soleAgent && names.scoreboards.length === 1) {
    return hit(`sb:${names.scoreboards[0]}`); // a replica's copy of the one scoreboard
  }
  if (names.subenvs.includes(inst)) {
    return hit(`sub:${inst}`);
  }
  if (inst === "vsqr") {
    return hit("vsqr");
  }
  if (inst === "probe_mon" && names.hasProbes) {
    return hit("probes");
  }
  return { id: "env", unit: null, exact: false };
}

// ---------------------------------------------------------------- coverage

export interface CoverageCell {
  pct: number;
  covered: number | null;
  total: number | null;
}

export interface CoverageRow {
  /** the instance path, top first: ["tb_top", "dut_inst"] */
  path: string[];
  /** by imc's column name ("Block", "Toggle", "CoverGroup Covered"…); a metric
   *  the instance does not have (`n/a`) is absent */
  metrics: Record<string, CoverageCell>;
}

/**
 * imc's `report -summary -text` table: a header row, a rule, then one row per
 * instance with its depth drawn as a tree prefix (`| | |--name`) and one cell
 * per metric — `n/a`, `71.43% (5/7)` or a bare `0.00%`. Columns are separated
 * by two or more spaces (a column NAME may contain one: "Fsm Average"). A row's
 * figures are the instance's OWN, not its subtree's.
 */
export function parseImcSummary(text: string): CoverageRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const head = lines.findIndex((l) => /^name\s{2,}/.test(l));
  if (head < 0) {
    return [];
  }
  const cols = lines[head].trim().split(/\s{2,}/).slice(1);
  const rows: CoverageRow[] = [];
  const stack: string[] = [];
  for (const line of lines.slice(head + 1)) {
    if (/^-+$/.test(line.trim())) {
      continue;
    }
    const m = /^((?:\| )*)(?:\|--)?(\S+)\s{2,}(.*)$/.exec(line);
    if (!m) {
      continue;
    }
    const depth = m[1].length / 2 + (line.slice(m[1].length).startsWith("|--") ? 1 : 0);
    stack.length = depth;
    stack[depth] = m[2];
    const cells = m[3].trim().split(/\s{2,}/);
    const metrics: Record<string, CoverageCell> = {};
    cols.forEach((name, i) => {
      const c = /^(\d+(?:\.\d+)?)%(?: \((\d+)\/(\d+)\))?$/.exec(cells[i] ?? "");
      if (c) {
        metrics[name] = {
          pct: Number(c[1]),
          covered: c[2] !== undefined ? Number(c[2]) : null,
          total: c[3] !== undefined ? Number(c[3]) : null,
        };
      }
    });
    rows.push({ path: stack.slice(0, depth + 1), metrics });
  }
  return rows;
}

// ----------------------------------------------------------------- summary

/** the reports of one element that say the same thing, folded */
export interface ResultMessage {
  severity: Severity;
  id: string;
  /** the FIRST message of the group (the others differ in their data) */
  message: string;
  count: number;
  file: string | null;
  line: number | null;
  /** the run the first one came from: `<test>.<seed>` */
  run: string;
  /** every run it came from, by its place in `ResultsSnapshot.runs`; only on a bench
   *  with configuration fields, where the runs differ in more than their seed */
  runs?: number[];
}

export interface ElementResult {
  fatals: number;
  errors: number;
  warnings: number;
  /** at most `MAX_MESSAGES` kinds, the most severe ones, worst first */
  messages: ResultMessage[];
}

/** a coverage figure shown on a box: "cg" for a covergroup, "block" / "expr" /
 *  "toggle" for the DUT's code coverage */
export interface CoverageFigure {
  label: string;
  pct: number;
  covered: number | null;
  total: number | null;
}

/** what the diagram draws: per element, and for the bench as a whole */
export interface ResultsSnapshot {
  runs: {
    run: string;
    test: string;
    seed: string;
    status: Verdict;
    /** the configuration fields it was built with; absent = its log does not say */
    fields?: RunFields;
  }[];
  /** the bench has configuration fields: the configuration declares some, or a run
   *  printed some. Absent = nothing is said about them */
  hasFields?: true;
  passed: number;
  failed: number;
  /** by diagram id: `agent:cmd`, `agent:cmd:u.monitor`, `sb:pkt_sb`, `env`… */
  elements: Record<string, ElementResult>;
  coverage: Record<string, CoverageFigure[]>;
  /** warnings / errors / fatals the simulator counted that are on no block (a
   *  line format the parser does not know): said, never silently short */
  missed: number;
}

export const MAX_MESSAGES = 12;

/**
 * Adds a kind to a capped list WITHOUT losing the worst: when the list is full
 * the least severe entry gives way to a more severe newcomer — first-come
 * dropped the fatal that ended the run behind eight earlier warnings.
 */
function keep(list: ResultMessage[], m: ResultMessage): void {
  if (list.length < MAX_MESSAGES) {
    list.push(m);
  } else {
    let weakest = 0;
    for (let i = 1; i < list.length; i++) {
      if (RANK[list[i].severity] <= RANK[list[weakest].severity]) {
        weakest = i; // the LAST of the least severe
      }
    }
    if (RANK[m.severity] > RANK[list[weakest].severity]) {
      list[weakest] = m;
    } else {
      return;
    }
  }
  list.sort((a, b) => RANK[b.severity] - RANK[a.severity]); // stable: order kept within a severity
}

function bump(e: ElementResult, r: UvmReport, run: string, at: number | null): void {
  if (r.severity === "fatal") {
    e.fatals += r.count;
  } else if (r.severity === "error") {
    e.errors += r.count;
  } else {
    e.warnings += r.count;
  }
  const same = e.messages.find(
    (m) => m.severity === r.severity && m.id === r.id && m.file === r.file && m.line === r.line
  );
  if (same) {
    same.count += r.count;
    if (at !== null && !same.runs?.includes(at)) {
      same.runs?.push(at);
    }
  } else {
    keep(e.messages, {
      severity: r.severity,
      id: r.id,
      message: r.message,
      count: r.count,
      file: r.file,
      line: r.line,
      run,
      ...(at !== null ? { runs: [at] } : {}),
    });
  }
}

/** the metrics of the DUT's code coverage worth a figure on its box */
const DUT_METRICS: readonly (readonly [string, string])[] = [
  ["Block", "block"],
  ["Expression", "expr"],
  ["Toggle", "toggle"],
];

/**
 * Folds the runs and the coverage rows into what the diagram shows. A report
 * goes to the element its path names; a path that names nothing known — or is
 * not under the test at all (`reporter`) — goes to the owner of its source file
 * if `ownerOfFile` knows one (the generation manifest), else to `env`. A report
 * is never dropped: an error nobody can see is worse than one on the wrong
 * box. A unit inside an agent is counted on the agent AND under
 * `agent:<a>:<unit>`, for the agent's own level.
 *
 * Coverage: a collector instance (`<agent>_cov_h`, or the implicit mode's
 * `cov`) puts its covergroup figure on `cov:<agent>`; `dut_inst` puts the
 * code-coverage figures on `dut` — summed over its SUBTREE (imc's rows are per
 * instance: a hierarchical DUT's top row alone would speak for its glue logic).
 */
export function summarizeResults(
  runs: readonly RunResult[],
  coverage: readonly CoverageRow[],
  names: BenchNames,
  ownerOfFile?: (file: string) => string | null
): ResultsSnapshot {
  const out: ResultsSnapshot = {
    runs: runs.map((r) => ({
      run: r.run, test: r.test, seed: r.seed, status: r.status,
      ...(r.fields ? { fields: r.fields } : {}),
    })),
    ...(names.hasFields || runs.some((r) => r.fields) ? { hasFields: true as const } : {}),
    passed: runs.filter((r) => r.status === "PASS").length,
    failed: runs.filter((r) => r.status === "FAIL").length,
    elements: {},
    coverage: {},
    missed: runs.reduce((n, r) => n + r.missed, 0),
  };
  const at = (id: string): ElementResult =>
    (out.elements[id] ??= { fatals: 0, errors: 0, warnings: 0, messages: [] });
  for (const [i, run] of runs.entries()) {
    const tag = runTag(run);
    const place = out.hasFields ? i : null;
    for (const r of run.reports) {
      const where = elementOfPath(r.path, names);
      const byFile = !where?.exact && r.file ? ownerOfFile?.(r.file) ?? null : null;
      const id = where?.exact ? where.id : byFile ?? where?.id ?? "env";
      bump(at(id), r, tag, place);
      if (where?.exact && where.unit) {
        bump(at(`${id}:${where.unit}`), r, tag, place);
      }
    }
  }
  const dutSum = new Map<string, { covered: number; total: number; whole: boolean; own: CoverageCell | null }>();
  for (const row of coverage) {
    const leaf = row.path[row.path.length - 1];
    const cg = row.metrics["CoverGroup Covered"] ?? row.metrics["CoverGroup Average"];
    if (leaf.endsWith("_cov_h")) {
      const agent = leaf.slice(0, -"_cov_h".length);
      if (cg && names.agents.includes(agent)) {
        out.coverage[`cov:${agent}`] = [{ label: "cg", ...cg }];
      }
    } else if (leaf === "cov" && cg && names.implicitCoverage) {
      out.coverage[`cov:${names.implicitCoverage}`] = [{ label: "cg", ...cg }];
    }
    const depth = row.path.indexOf("dut_inst");
    if (depth >= 0) {
      for (const [col] of DUT_METRICS) {
        const c = row.metrics[col];
        if (!c) {
          continue;
        }
        const s = dutSum.get(col) ?? { covered: 0, total: 0, whole: true, own: null };
        if (c.covered !== null && c.total !== null) {
          s.covered += c.covered;
          s.total += c.total;
        } else {
          s.whole = false; // a bare percentage cannot be summed
        }
        if (depth === row.path.length - 1) {
          s.own = c;
        }
        dutSum.set(col, s);
      }
    }
  }
  const figs: CoverageFigure[] = [];
  for (const [col, label] of DUT_METRICS) {
    const s = dutSum.get(col);
    if (!s) {
      continue;
    }
    if (s.whole && s.total > 0) {
      figs.push({
        label,
        pct: Math.round((s.covered / s.total) * 10000) / 100,
        covered: s.covered,
        total: s.total,
      });
    } else if (s.own) {
      figs.push({ label, ...s.own }); // the DUT's own row: the best that can be said
    }
  }
  if (figs.length) {
    out.coverage.dut = figs;
  }
  return out;
}

/** the worst severity an element shows, or null when it has nothing */
export function worstOf(
  e: Pick<ElementResult, "fatals" | "errors" | "warnings"> | undefined | null
): "fatal" | "error" | "warning" | null {
  if (!e) {
    return null;
  }
  return e.fatals ? "fatal" : e.errors ? "error" : e.warnings ? "warning" : null;
}

// ------------------------------------------------------ what a level shows

/** what one block of a level shows: its own results, or those of what is inside it */
export interface NodeResult {
  fatals: number;
  errors: number;
  warnings: number;
  messages: ResultMessage[];
  coverage: CoverageFigure[];
}

export interface LevelResults {
  /** by block id of the level */
  nodes: Record<string, NodeResult>;
  /** what was reported and has NO block on this level (the env's own reports
   *  at the env level, the rest of the bench at an agent's level): shown next
   *  to the header's verdicts, so that no level is ever silently clean */
  elsewhere: NodeResult | null;
}

/**
 * The results of the blocks drawn on ONE level of the verification view
 * (`focus`: "" the testbench, "env", "agent:<a>"; `nodeIds`: the level's
 * blocks). The diagram shows one level at a time, so a result is drawn on the
 * block that REPRESENTS its element there:
 *
 *   - the element's own block when the level has it (`sb:x`, `agent:cmd`,
 *     and a cross-block scoreboard's `xsb:x` at the testbench level);
 *   - at the testbench level, the `env` block for everything inside the
 *     environment — an error two levels down is still an error on screen;
 *   - at an agent's level, a unit's reports on its `u.<unit>` block (the
 *     snapshot keeps them under `agent:<a>:u.<unit>`).
 *
 * What has no block on the level is `elsewhere`. A unit's reports are already
 * counted on its agent, so the unit keys are read ONLY at that agent's level —
 * where the agent's own total counts for `elsewhere` only by what its drawn
 * units do not already show. Coverage is never summed upwards: a figure is a
 * property of one instance (`cov:<agent>`, `dut`), shown where that block is.
 */
export function levelResults(
  snapshot: ResultsSnapshot | null | undefined,
  focus: string,
  nodeIds: readonly string[]
): LevelResults {
  const nodes: Record<string, NodeResult> = {};
  if (!snapshot) {
    return { nodes, elsewhere: null };
  }
  const ids = new Set(nodeIds);
  const here = /^agent:[^:]+$/.test(focus) ? focus : null;
  const blank = (): NodeResult => ({ fatals: 0, errors: 0, warnings: 0, messages: [], coverage: [] });
  const elsewhere = blank();
  const add = (n: NodeResult, e: ElementResult, sign = 1): void => {
    n.fatals += sign * e.fatals;
    n.errors += sign * e.errors;
    n.warnings += sign * e.warnings;
    if (sign > 0) {
      for (const m of e.messages) {
        keep(n.messages, m);
      }
    }
  };
  const nodeFor = (key: string): string | null => {
    if (ids.has(key)) {
      return key;
    }
    if (key.startsWith("sb:") && ids.has(`x${key}`)) {
      return `x${key}`;
    }
    return ids.has("env") && key !== "dut" ? "env" : null;
  };
  for (const [key, e] of Object.entries(snapshot.elements)) {
    const unit = /^(agent:[^:]+):(u\..+)$/.exec(key);
    if (unit) {
      if (here === unit[1] && ids.has(unit[2])) {
        add((nodes[unit[2]] ??= blank()), e);
        add(elsewhere, e, -1); // already inside the agent's total, counted below
      }
      continue;
    }
    const id = nodeFor(key);
    add(id ? (nodes[id] ??= blank()) : elsewhere, e);
  }
  for (const [key, figs] of Object.entries(snapshot.coverage)) {
    if (ids.has(key)) {
      (nodes[key] ??= blank()).coverage = figs;
    }
  }
  const any = elsewhere.fatals + elsewhere.errors + elsewhere.warnings > 0;
  return { nodes, elsewhere: any ? elsewhere : null };
}

/** the worst severity a block shows, or null */
export function worstOfNode(n: NodeResult | undefined | null): "fatal" | "error" | "warning" | null {
  return worstOf(n);
}

/** one message as a line: `UVM_ERROR [SB_NOEXP] ×102 — text (file:84, test.1)` */
export function messageLine(m: ResultMessage): string {
  const sev = `UVM_${m.severity.toUpperCase()}`;
  const base = m.file ? m.file.replace(/^.*[\\/]/, "") : "";
  const where = [base ? `${base}${m.line ? `:${m.line}` : ""}` : "", m.run].filter(Boolean).join(", ");
  return `${sev} [${m.id}]${m.count > 1 ? ` ×${m.count}` : ""} — ${m.message}${where ? ` (${where})` : ""}`;
}

/** `✕ 3` / `! 2`: failures first — a block with errors shows them, not its warnings */
export function countLabel(n: Pick<NodeResult, "fatals" | "errors" | "warnings">): string {
  const bad = n.fatals + n.errors;
  return bad ? `✕ ${bad}` : `! ${n.warnings}`;
}

type Runs = ResultsSnapshot["runs"];

/** one configuration the runs were built with: the SAME values, whatever set them */
interface Configuration {
  /** its number in the report */
  n: number;
  /** of its first run; the number of the fields is that of all of them */
  fields: RunFields;
  /** its runs, by their place in `ResultsSnapshot.runs`, the failed ones first */
  runs: number[];
  /** the fields that are not at their default, or that the command line gave in some run:
   *  `times` = how many times it did, by run */
  values: { v: FieldValue; times: Map<number, number> }[];
}

/** the order in which runs are named: what is looked for first */
const NAMED_FIRST: Readonly<Record<Verdict, number>> = { FAIL: 0, UNKNOWN: 1, PASS: 2 };

/**
 * The runs by their configuration, for the report, the header's tooltip and a badge's menu:
 * one grouping, so that a number means the same in all three. Two runs with the same values
 * are one configuration, also where the command line gave a value to one of them and the
 * test to the other. The ones with a failed run come first. `unknown`: the runs whose log
 * does not say.
 */
function configurationsOf(runs: Runs): { all: Configuration[]; unknown: number[] } {
  const groups = new Map<string, number[]>();
  const unknown: number[] = [];
  const failedFirst = runs.map((_, i) => i).sort((a, b) => NAMED_FIRST[runs[a].status] - NAMED_FIRST[runs[b].status] || a - b);
  for (const i of failedFirst) {
    const f = runs[i].fields;
    if (!f) {
      unknown.push(i);
      continue;
    }
    const other = f.values.filter(differs).map((v) => [v.address, v.value, v.dflt].join("\0")).sort();
    const key = JSON.stringify([other, f.values.length + f.atDefault, f.cut ?? false, f.more ?? 0, f.read]);
    const group = groups.get(key) ?? [];
    group.push(i);
    groups.set(key, group);
  }
  const first = (of: number[]): number => (runs[of[0]].status === "FAIL" ? 0 : runs.length) + Math.min(...of);
  const all = [...groups.values()]
    .sort((a, b) => first(a) - first(b))
    .map((of, i): Configuration => {
      const values = new Map<string, Configuration["values"][number]>();
      for (const r of of) {
        for (const v of runs[r].fields?.values ?? []) {
          const at = values.get(v.address) ?? { v, times: new Map<number, number>() };
          if (v.given) {
            at.times.set(r, v.given);
          }
          values.set(v.address, at);
        }
      }
      return { n: i + 1, fields: runs[of[0]].fields as RunFields, runs: of, values: [...values.values()] };
    });
  return { all, unknown };
}

/** a printed value to be read (an enumeration that holds none of its names prints nothing) */
const valueText = (v: FieldValue): string => v.value.split(" ").map((one) => one || "(no name)").join(" ");

/** ... short: of an agent with many copies, the ones that are not like the others. `whole`:
 *  nothing was left out */
function shortValue(v: FieldValue, max = 32): { text: string; whole: boolean } {
  const text = valueText(v);
  if (text.length <= max) {
    return { text, whole: true };
  }
  const copies = v.value.split(" ").map((one) => one || "(no name)");
  if (copies.length === 1) {
    return { text: `${text.slice(0, max - 1)}…`, whole: false };
  }
  const by = new Map<string, number[]>();
  copies.forEach((one, i) => by.set(one, [...(by.get(one) ?? []), i]));
  const [[most, same], ...others] = [...by].sort(([, a], [, b]) => b.length - a.length);
  if (!others.length) {
    return { text: `${most} in all ${copies.length} copies`, whole: true };
  }
  const named = others.slice(0, 3).map(([one, at]) =>
    `${one} in ${at.length > 1 ? "copies" : "copy"} ${at.slice(0, 4).join(", ")}${at.length > 4 ? ", …" : ""}`);
  const whole = others.length <= 3 && others.every(([, at]) => at.length <= 4);
  // ("the others" are all the ones not named here only where each of those is)
  const common = whole ? `, ${most} in the others` : `; ${most} in ${same.length} ${same.length > 1 ? "copies" : "copy"}`;
  return { text: `${named.join(", ")}${others.length > 3 ? ", …" : ""} of 0-${copies.length - 1}${common}`, whole };
}

/** run names, the first few */
const tagList = (runs: Runs, of: readonly number[], max = 3): string =>
  of.slice(0, max).map((i) => runTag(runs[i])).join(", ") + (of.length > max ? `, … (+${of.length - max})` : "");

/**
 * What runs were built with, for a tooltip or a menu: a row for each configuration that is
 * not all defaults, the runs at their defaults and the ones whose log does not say after
 * them, so that no run is left out without a word. A row names a few fields, in the order
 * in which they tell one run from another:
 *  - what the command line gave;
 *  - ONE field that differs between the configurations shown, the same in every row and the
 *    one that tells most of them apart, or two rows would read alike;
 *  - ONE that tells the failed runs from the passed ones: the same value in all that
 *    failed, and in none that passed;
 *  - what differs between the configurations shown or has several values in the regression;
 *  - what some configuration that is not all defaults does not have;
 *  - the rest.
 * The two that are ONE are named however much the command line gave, each in the place of
 * the last field that tells no row from another (or of the last one).
 * Where that is not all, or another configuration reads the same, it has its number in the
 * report. `values`: the row is of runs that are known to differ from the defaults.
 */
function configurationRows(runs: Runs, of: ReadonlySet<number>, max: number): { tags: string; said: string; values: boolean }[] {
  const { all, unknown } = configurationsOf(runs);
  const other = (c: Configuration): Configuration["values"] => c.values.filter(({ v }) => differs(v));
  const whole = (c: Configuration): boolean => !c.fields.cut && !c.fields.more;
  const mine = (c: Configuration): number[] => c.runs.filter((i) => of.has(i));
  const here = all.filter((c) => mine(c).length);
  /** the values a field has in these where it is not at its default */
  const valuesIn = (among: readonly Configuration[]): Map<string, Set<string>> => {
    const out = new Map<string, Set<string>>();
    for (const { v } of among.flatMap(other)) {
      out.set(v.address, (out.get(v.address) ?? new Set<string>()).add(v.value));
    }
    return out;
  };
  const [shownValues, values] = [valuesIn(here), valuesIn(all)];
  /** the fields that some of these configurations have off their defaults and some have
   *  not. A run at its defaults differs in all of them, and a log that was cut does not
   *  say: neither tells which field matters */
  const apart = (among: readonly Configuration[]): Set<string> => {
    const sets = among.filter((c) => whole(c) && other(c).length).map((c) => new Set(other(c).map(({ v }) => v.address)));
    return new Set(sets.flatMap((s) => [...s]).filter((address) => sets.some((s) => !s.has(address))));
  };
  const [near, far] = [apart(here), apart(all)];
  /** the one value that a field has in every failed run and in no passed one, by address.
   *  (A passed run at its defaults says so too; a log that is not known in full does not,
   *  and without a failed and a passed one that are, nothing is known.) */
  const ended = (status: Verdict): Map<string, string>[] =>
    all.filter((c) => whole(c) && c.runs.some((i) => runs[i].status === status)).map((c) => new Map(other(c).map(({ v }) => [v.address, v.value])));
  const [failed, passed] = [ended("FAIL"), ended("PASS")];
  const tells = (v: FieldValue): boolean =>
    passed.length > 0 && failed.length > 0 &&
    failed.every((c) => c.get(v.address) === v.value) && passed.every((c) => c.get(v.address) !== v.value);
  const several = (of: Map<string, Set<string>>, address: string): boolean => (of.get(address)?.size ?? 0) > 1;
  const rank = (address: string): number =>
    several(values, address) || near.has(address) ? 3 : far.has(address) ? 4 : 5;
  const reads = (c: Configuration): string =>
    JSON.stringify([whole(c), ...other(c).map(({ v }) => `${v.address} = ${v.value}`).sort()]);
  const alike = new Map<string, number>();
  for (const key of all.map(reads)) {
    alike.set(key, (alike.get(key) ?? 0) + 1);
  }
  const differ = (address: string): boolean => several(shownValues, address) || near.has(address);
  /** the field that tells most of the configurations shown apart, or null: of as many, one
   *  that the command line gave, then the first one printed */
  const apartBy = ((): string | null => {
    const sets = here.filter((c) => whole(c) && other(c).length);
    const given = new Set(sets.flatMap((c) => other(c).filter(({ times }) => mine(c).some((r) => times.has(r))).map(({ v }) => v.address)));
    const maps = sets.map((c) => new Map(other(c).map(({ v }) => [v.address, v.value])));
    let [best, most] = [null as string | null, 0];
    for (const address of new Set([...given, ...maps.flatMap((m) => [...m.keys()])])) {
      const groups = new Map<string | undefined, number>();
      maps.forEach((m) => groups.set(m.get(address), (groups.get(m.get(address)) ?? 0) + 1));
      // pairs of configurations with two values (a field at its default is a value too)
      const pairs = maps.length ** 2 - [...groups.values()].reduce((sum, n) => sum + n ** 2, 0);
      if (pairs > most) {
        [best, most] = [address, pairs];
      }
    }
    return best;
  })();
  const line = (c: Configuration): string => {
    const at = mine(c);
    const set = other(c).map(({ v, times }, i) => ({ v, i, given: at.filter((r) => times.has(r)).length }));
    const toldBy = set.find((x) => tells(x.v));
    const fields = set
      .map((x) => ({ ...x, rank: x.given ? 0 : x.v.address === apartBy ? 1 : x === toldBy ? 2 : rank(x.v.address) }))
      .sort((a, b) => a.rank - b.rank || a.i - b.i);
    // these two are named whatever else there is, in the place of another
    const keep = (x: (typeof fields)[number]): boolean => x.v.address === apartBy || x.i === toldBy?.i;
    for (const late of fields.slice(4).filter(keep)) {
      const free = [3, 2, 1, 0].filter((i) => !keep(fields[i]));
      const spare = free.find((i) => !differ(fields[i].v.address)) ?? free[0];
      fields.splice(fields.indexOf(late), 1);
      const [out] = fields.splice(spare, 1);
      fields.splice(3, 0, late, out);
    }
    const shown = fields.slice(0, 4).map(({ v, given }) => {
      const value = shortValue(v);
      const mark = !given ? "" : given === at.length ? " (command line)" : ` (command line in ${given} of ${at.length})`;
      return { text: `${v.address} = ${value.text}${mark}`, whole: value.whole };
    });
    const rest = fields.length - shown.length;
    const number = rest || shown.some((s) => !s.whole) || (alike.get(reads(c)) ?? 0) > 1;
    const notes = [rest ? `+${rest}` : "", number ? `configuration ${c.n} in the report` : ""].filter(Boolean).join("; ");
    return (
      shown.map((s) => s.text).join(", ") +
      (notes ? `${rest ? ", …" : ""} (${notes})` : "") +
      (whole(c) ? "" : " (there may be others)")
    );
  };
  const row = (at: readonly number[], said: string, values = false): { tags: string; said: string; values: boolean }[] =>
    at.length ? [{ tags: tagList(runs, at), said, values }] : [];
  const set = here.filter((c) => other(c).length);
  const plain = (known: boolean): number[] => here.filter((c) => !other(c).length && whole(c) === known).flatMap(mine);
  const more = set.slice(max);
  const left = more.flatMap(mine).length;
  return [
    ...set.slice(0, max).flatMap((c) => row(mine(c), line(c), true)),
    ...(more.length
      ? [{ tags: "", said: `… and ${more.length} more configuration${more.length === 1 ? "" : "s"}, of ${left} run${left === 1 ? "" : "s"} (see the report)`, values: true }]
      : []),
    ...row(plain(true), "every field at its default"),
    ...row(plain(false), "configuration not known in full"),
    ...row(unknown.filter((i) => of.has(i)), "configuration not known"),
  ];
}

/** the runs that failed, for the header's tooltip: by name; on a bench with configuration
 *  fields by what they were built with */
export function failedRuns(snapshot: ResultsSnapshot, max = 5): string {
  const bad = snapshot.runs.flatMap((r, i) => (r.status === "FAIL" ? [i] : []));
  if (!snapshot.hasFields) {
    const rest = bad.length > max ? [`… (+${bad.length - max})`] : [];
    return [...bad.slice(0, max).map((i) => runTag(snapshot.runs[i])), ...rest].join(", ");
  }
  return configurationRows(snapshot.runs, new Set(bad), max)
    .map(({ tags, said }) => (tags ? `${tags}: ${said}` : said))
    .join("\n");
}

/** the menu of a result badge: what the runs its messages come from were built with. A
 *  message is folded over ALL its runs and names the first, so each of them counts here.
 *  Nothing where no run is known to differ from the defaults */
export function messageRunRows(
  snapshot: ResultsSnapshot,
  messages: readonly ResultMessage[],
  max = 4
): string[] {
  const rows = configurationRows(snapshot.runs, new Set(messages.flatMap((m) => m.runs ?? [])), max);
  return rows.some((r) => r.values)
    ? rows.map(({ tags, said }) => (!tags ? said : `${tags}: ${said.startsWith("configuration") ? "" : "built with "}${said}`))
    : [];
}

/** the tooltip of the header's sentence; `when` = the time of the newest verdict */
export function resultsTitle(
  snapshot: ResultsSnapshot,
  is: { when: string | null; stale: boolean; covStale: boolean; unparsed: number }
): string {
  const { missed, failed, hasFields } = snapshot;
  return (
    "Simulation results, read from the files the regression left" +
    (is.when !== null ? ` (${is.when})` : "") +
    (failed && !hasFields ? ` — failed: ${failedRuns(snapshot)}` : "") +
    (is.unparsed ? ` — ${is.unparsed} log(s) not parsed: those runs count by verdict only` : "") +
    (missed ? ` — ${missed} report(s) the simulator counted could not be read: on no block` : "") +
    (is.stale ? " — STALE: the configuration changed after at least one of these runs" : "") +
    (is.covStale ? " — the coverage summary is older than the runs or the configuration" : "") +
    ". Click for the report." +
    (failed && hasFields ? `\nThe failed runs, by the configuration they were built with:\n${failedRuns(snapshot)}` : "")
  );
}

/** the header's sentence: the VERDICTS of the runs (never an error count: a
 *  passing run can warn, a failing one can fail without a single report) */
export function resultsChip(
  snapshot: ResultsSnapshot,
  stale: boolean
): { text: string; tone: "pass" | "fail" | "unknown" } {
  const total = snapshot.runs.length;
  const other = total - snapshot.passed - snapshot.failed;
  const tone = snapshot.failed ? "fail" : other ? "unknown" : "pass";
  const text =
    (snapshot.failed
      ? `Runs: ${snapshot.passed}/${total} passed`
      : `Runs: ${snapshot.passed} passed`) +
    (other ? `, ${other} without a verdict` : "") +
    (stale ? " (stale)" : "");
  return { text, tone };
}

export interface ReportState {
  snapshot: ResultsSnapshot;
  dir: string;
  /** the newest verdict's time (ms), or null */
  at: number | null;
  /** runs counted by verdict only (a log too large, or beyond the run limit) */
  unparsed: number;
}

/** runs named in one entry of the report; the table of the runs names them all */
const MAX_NAMED_RUNS = 12;

/** a run's name, and its test where that is another name, as code: `_` is markup outside it */
const shownRun = (tag: string, test: string, name = tag): string =>
  `\`${tag}\`${name === test ? "" : ` (\`${test}\`)`}`;

/** how the verdicts of some runs are said, in the order in which the runs are named */
const VERDICTS: readonly (readonly [Verdict, string])[] = [
  ["FAIL", "failed"],
  ["UNKNOWN", "without a verdict"],
  ["PASS", "passed"],
];

/**
 * The configuration of the runs, for the report: an entry for each DIFFERENT
 * configuration, with the verdicts of its runs and only what is not simply a default, and
 * each run's entry for the table of the runs. A wide seed sweep is one entry, and forty
 * fields at their defaults are a number.
 */
function configurations(runs: Runs): { of: string[]; lines: string[] } {
  const { all, unknown } = configurationsOf(runs);
  const names = (at: readonly number[], max: number): string =>
    at.slice(0, max).map((i) => shownRun(runTag(runs[i]), runs[i].test, runs[i].run)).join(", ");
  const head = (title: string, at: readonly number[]): string[] => {
    const by = VERDICTS.map(([status, said]) => ({ said, at: at.filter((i) => runs[i].status === status) })).filter((v) => v.at.length);
    const one = by.length === 1;
    const verdicts = one ? `${at.length > 1 ? "all " : ""}${by[0].said}` : by.map((v) => `${v.at.length} ${v.said}`).join(", ");
    let left = MAX_NAMED_RUNS;
    const named = by.flatMap((v) => {
      const some = left > 0 ? [`${one ? "" : `${v.said}: `}${names(v.at, left)}`] : [];
      left -= v.at.length;
      return some;
    });
    return [
      `### ${title} — ${at.length} run${at.length === 1 ? "" : "s"}: ${verdicts}`,
      "",
      named.join("; ") + (left < 0 ? `, … and ${-left} more (the table above says which)` : ""),
      "",
    ];
  };
  const lines = [
    "## Configuration of the runs",
    "",
    "The configuration fields as each run printed them at time 0: the values the environment was built with. Code that changes a field later is not in the log. Runs with the same values are one entry." +
      (runs.some((r) => r.fields?.values.some((v) => v.value.includes(" ")))
        ? " Several values in one field are those of an agent's copies, in order."
        : ""),
    "",
  ];
  for (const c of all) {
    const f = c.fields;
    const list = (vs: Configuration["values"], last: (at: readonly number[]) => string = () => ""): string =>
      vs
        .map(({ v, times }) => {
          const n = [...new Set(times.values())].sort((a, b) => b - a);
          const twice = (n[0] ?? 0) < 2 ? "" : `; given ${n.length > 1 ? "up to " : ""}${n[0]} times, the first counts`;
          return `\`${v.address} = ${valueText(v)}\` (default \`${v.dflt}\`${twice})${last([...times.keys()])}`;
        })
        .join(", ");
    const given = c.values.filter((v) => v.times.size === c.runs.length);
    const set = c.values.filter((v) => !v.times.size);
    const some = c.values.filter((v) => v.times.size > 0 && v.times.size < c.runs.length);
    const n = f.values.length + f.atDefault - c.values.length;
    lines.push(...head(`Configuration ${c.n}`, c.runs));
    if (given.length) {
      lines.push(`- from the command line: ${list(given)}`);
    }
    if (some.length) {
      lines.push(
        `- from the command line in some of the runs: ${list(some, (at) =>
          ` in ${at.slice(0, MAX_NAMED_RUNS).map((i) => `\`${runTag(runs[i])}\``).join(", ")}${at.length > MAX_NAMED_RUNS ? `, … and ${at.length - MAX_NAMED_RUNS} more` : ""}`
        )}`
      );
    }
    if (set.length) {
      lines.push(`- set by the test or by code: ${list(set)}`);
    }
    if (n) {
      lines.push(`- at the default: ${n}${c.values.length ? " other" : ""} field${n === 1 ? "" : "s"}`);
    }
    if (f.cut) {
      lines.push("- there may be other fields: the log stops among these lines, or one of them could not be read");
    }
    if (f.more) {
      lines.push(`- not read: ${f.more} more`);
    }
    lines.push("");
  }
  if (unknown.length) {
    lines.push(
      ...head("Not known", unknown),
      "No values were read from the logs of these runs, so they may have had any. Possible reasons: the log is missing or was not parsed; the messages were switched off (`+UVM_VERBOSITY=UVM_NONE`); the run has not come that far, or stopped before, as it does when it refuses a value (`UVM_FATAL [KNOB]`); the bench was generated before it had fields.",
      ""
    );
  }
  const number = new Map(all.flatMap((c) => c.runs.map((i): [number, string] => [i, String(c.n)])));
  return { of: runs.map((_, i) => number.get(i) ?? "not known"), lines };
}

/**
 * The results as a document (the "Simulation results" report): the runs, on a bench
 * with configuration fields what each was built with, then every element with its
 * folded messages, worst first, then the coverage figures. What makes the picture incomplete — stale, old coverage, runs
 * without a verdict, logs not parsed, reports not recognised — is SAID at the
 * top: a report that looks complete and is not is the failure this row must
 * not have.
 */
export function resultsReport(
  state: ReportState,
  opts: { name: string; stale: boolean; covStale?: boolean }
): string {
  const s = state.snapshot;
  const other = s.runs.length - s.passed - s.failed;
  const lines: string[] = [`# Simulation results — ${opts.name}`, ""];
  lines.push(
    `${s.runs.length} run${s.runs.length === 1 ? "" : "s"}: ${s.passed} passed, ${s.failed} failed` +
      (other ? `, ${other} without a verdict (still running, or stopped)` : "") +
      (state.at !== null ? ` — ${new Date(state.at).toISOString().replace("T", " ").slice(0, 16)} UTC` : "")
  );
  lines.push("", `Read from \`${state.dir}\`. Nothing here was run by the extension.`);
  if (opts.stale) {
    lines.push(
      "",
      "**Stale:** the configuration changed after at least one of these runs — they describe an older bench."
    );
  }
  if (opts.covStale) {
    lines.push(
      "",
      "**Old coverage:** the coverage summary is older than the runs (or than the configuration) — it was not rewritten by this regression."
    );
  }
  if (state.unparsed) {
    lines.push(
      "",
      `**Partial:** ${state.unparsed} log${state.unparsed === 1 ? " was" : "s were"} not parsed (too large, or beyond the run limit) — those runs count by verdict only.`
    );
  }
  if (s.missed) {
    lines.push(
      "",
      `**Partial:** the simulator counted ${s.missed} more warning / error / fatal report${s.missed === 1 ? "" : "s"} than could be read from the logs — ${s.missed === 1 ? "it is" : "they are"} on no block.`
    );
  }
  const conf = s.hasFields ? configurations(s.runs) : null;
  lines.push(
    "", "## Runs", "",
    `| run | seed | status |${conf ? " configuration |" : ""}`,
    `| --- | --- | --- |${conf ? " --- |" : ""}`
  );
  for (const [i, r] of s.runs.entries()) {
    // a named run of `regress.runs`: which test it runs is said beside its name
    const name = conf ? shownRun(r.run, r.test) : r.run === r.test ? r.run : `${r.run} (${r.test})`;
    lines.push(`| ${name} | ${r.seed || "—"} | ${r.status === "UNKNOWN" ? "no verdict" : r.status} |${conf ? ` ${conf.of[i]} |` : ""}`);
  }
  if (conf) {
    lines.push("", ...conf.lines.slice(0, -1));
  }
  const elements = Object.entries(s.elements)
    .filter(([id]) => !/^agent:[^:]+:u\./.test(id)) // a unit is already in its agent
    .sort(
      ([, a], [, b]) => b.fatals - a.fatals || b.errors - a.errors || b.warnings - a.warnings
    );
  lines.push("", "## By element", "");
  if (!elements.length) {
    lines.push("No warning, error or fatal was reported.");
  }
  for (const [id, e] of elements) {
    const counts = [
      e.fatals ? `${e.fatals} fatal${e.fatals === 1 ? "" : "s"}` : "",
      e.errors ? `${e.errors} error${e.errors === 1 ? "" : "s"}` : "",
      e.warnings ? `${e.warnings} warning${e.warnings === 1 ? "" : "s"}` : "",
    ].filter(Boolean);
    lines.push(`### \`${id}\` — ${counts.join(", ")}`, "");
    for (const m of e.messages) {
      lines.push(`- ${messageLine(m)}`);
    }
    const shown = e.messages.reduce((n, m) => n + m.count, 0);
    const all = e.fatals + e.errors + e.warnings;
    if (all > shown) {
      lines.push(`- … and ${all - shown} more of other, less severe kinds (see the logs)`);
    }
    lines.push("");
  }
  const cov = Object.entries(s.coverage);
  if (cov.length) {
    lines.push("## Coverage", "");
    for (const [id, figs] of cov) {
      lines.push(
        `- \`${id}\`: ` +
          figs
            .map(
              (f) =>
                `${f.label} ${f.pct}%` +
                (f.covered !== null && f.total !== null ? ` (${f.covered}/${f.total})` : "")
            )
            .join(", ")
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}
