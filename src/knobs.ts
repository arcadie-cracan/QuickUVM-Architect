// The declared configuration fields (`knobs:`, quick-uvm 1.14.0) — PURE (no vscode, no
// yaml): the panel, the mutations (src/yamlops.ts) and the findings
// (src/configcheck.ts) ask here.
//
// A field is declared on an agent (`<agent>_cfg` has it), or in the top-level `knobs:`,
// under `env:` (`<dut>_env_cfg`) or `test:` (`<dut>_test_cfg`). It has ONE address,
// `<container>.<field>`; the container is the agent (`jb`), `env`, `test`, a composed
// block for that block's environment (`left`), or an agent of it (`left.jb`). A test
// gives a value with `knobs: {<address>: <value>}`, a run of the regression with
// `plusargs: {knob.<address>: <value>}`.
//
// The rules are the generator's (`KnobConfig`, `_check_knobs` of `quick_uvm/models.py`);
// scenario 31 of `test:e2e` asks it about each of them. They want the values as
// quick-uvm reads them: a configuration from `asRead` (src/yamlread.ts), which
// `parseQuvm` and the host's `current` are.
//
// Who declares what: a block's fields are in the block's own file and a VIP's in the
// VIP. Here they have values only. What was not read (a nested block, a VIP without a
// manifest) is UNKNOWN, and nothing is said about it.

import { isSvName } from "./heuristics";
import { declaresKnobs, isComposition, mappings, sameFileName, type QuvmAgent, type QuvmConfig, type QuvmKnob } from "./quickuvm";
import { agentGeneratedNames } from "./sequences";
import { blockPrefix, vipKey } from "./teststart";

export type Blocks = Readonly<Record<string, QuvmConfig | null | undefined>>;
type Obj = Record<string, unknown>;
type Path = (string | number)[];

const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const there = (v: unknown): boolean => v !== undefined && v !== null;
const vip = (a: QuvmAgent): boolean => there(a.from_vip);

// ------------------------------------------------- a value

/** what a field holds. `low` / `high`: of a number; `labels`: of an enumeration */
export type KnobForm =
  | { kind: "width"; width: number; low: bigint; high: bigint }
  | { kind: "int"; low: bigint; high: bigint }
  | { kind: "enum"; labels: readonly string[] };

const INT_LOW = -(1n << 31n);
const INT_HIGH = (1n << 31n) - 1n;
const DIGITS = /^(-?)(0x[0-9a-fA-F]+|[0-9]+)$/;

/** the whole number in `v`, where the schema wants one (pydantic's lax `int`): null for
 *  none, UNDEFINED for a number too big for JavaScript to have kept */
function whole(v: unknown): bigint | null | undefined {
  if (typeof v === "boolean") {
    return v ? 1n : 0n;
  }
  if (typeof v === "number") {
    return !Number.isInteger(v) ? null : Number.isSafeInteger(v) ? BigInt(v) : undefined;
  }
  if (typeof v !== "string") {
    return null;
  }
  const m = /^\s*([-+]?)(\d(?:_?\d)*)(?:\.0+)?\s*$/.exec(v);
  return m ? BigInt(m[2].replace(/_/g, "")) * (m[1] === "-" ? -1n : 1n) : null;
}

/** ... and where a field's value stands: `0x1F` in quotes is a number there too */
function number(v: unknown): bigint | null | undefined {
  const m = typeof v === "string" ? DIGITS.exec(v) : null;
  return m ? BigInt(m[2]) * (m[1] ? -1n : 1n) : whole(v);
}

/** the form a declaration says, or null where quick-uvm refuses what it says */
export function knobForm(knob: QuvmKnob | null | undefined): KnobForm | null {
  return isObj(knob) && !formProblems(knob).length ? formOf(knob) : null;
}

function formOf(k: Obj): KnobForm {
  if (there(k.enum)) {
    return { kind: "enum", labels: Object.keys(k.enum as Obj) };
  }
  if (there(k.width)) {
    const width = Number(whole(k.width));
    return { kind: "width", width, low: 0n, high: (1n << BigInt(width)) - 1n };
  }
  return { kind: "int", low: INT_LOW, high: INT_HIGH };
}

/** `a`, `a or b`, `a, b or c` */
function either(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

/** what a value of the field must be: `slow or fast`, `0 to 255` */
export function knobRange(form: KnobForm): string {
  return form.kind === "enum" ? either(form.labels) : `${form.low} to ${form.high}`;
}

/**
 * The value a field holds for `v`, as text (`31`, `slow`; what `quick-uvm resolve`
 * says): null where quick-uvm refuses it, UNDEFINED where this cannot be told.
 */
export function knobValue(form: KnobForm, v: unknown): string | null | undefined {
  if (form.kind === "enum") {
    return typeof v === "string" && form.labels.includes(v) ? v : null;
  }
  const n = number(v);
  return typeof n === "bigint" ? (n >= form.low && n <= form.high ? String(n) : null) : n;
}

// ------------------------------------------------- what a file declares

export type KnobKind = "env" | "agent" | "test";

export interface KnobField {
  address: string;
  name: string;
  /** null: the declaration is refused, so nothing is said about a value */
  form: KnobForm | null;
  /** the declaration, with what a merge key brings to it in its place */
  knob: QuvmKnob;
  /** its place in the container's list, as the file has it */
  index: number;
}

export interface KnobContainer {
  /** the address without the field */
  name: string;
  kind: KnobKind;
  /** in this file, in a composed block's, or in a VIP's manifest */
  from: "here" | "block" | "vip";
  /** the file of the block, as `subenvs[].config` has it */
  file?: string;
  /** the configuration class, where its name is known */
  cls: string | null;
  fields: KnobField[];
  /** `here`: where the list is, as a path of the document */
  at?: Path;
  /** `block`: which entry of `subenvs`; `has`: names that its class has only here, where
   *  the block's classes get a prefix (its own file is asked with its own names) */
  sub?: number;
  has?: string[];
}

export interface KnobView {
  containers: KnobContainer[];
  /** every field a test of this bench can set, by address */
  fields: Map<string, KnobField>;
  /** what was not read: every address that begins with one of these and a dot */
  unread: string[];
}

/** the entries of a list with their own index (a half-typed file has others) */
const entries = (v: unknown): { it: Obj; at: number }[] =>
  (Array.isArray(v) ? v : []).flatMap((it: unknown, at) => (isObj(it) ? [{ it, at }] : []));

function fieldsOf(list: unknown, container: string): KnobField[] {
  const own = entries(list).map(({ it, at }) => ({ knob: flatKnob(it as QuvmKnob), index: at })).filter(({ knob }) => isText(knob.name));
  const names = own.map(({ knob }) => knob.name);
  return own.map(({ knob, index }) => ({
    address: `${container}.${String(knob.name)}`,
    name: String(knob.name),
    form: names.filter((n) => n === knob.name).length === 1 ? knobForm(knob) : null,
    knob,
    index,
  }));
}

/** whether `it` takes `key` from elsewhere: YAML's merge key (`<<: *base`) is a key like
 *  another to this parser, and what it brings has no place here */
function mergesIn(it: Obj, key: string, seen: unknown[] = []): boolean {
  return !(key in it) && [it["<<"]].flat().some(
    (from) => isObj(from) && !seen.includes(from) && (key in from || mergesIn(from, key, [...seen, from]))
  );
}

/** a mapping with what its merge keys bring in their place, as quick-uvm gets it */
function flat(it: Obj, seen: readonly unknown[] = []): Obj {
  if (!Object.hasOwn(it, "<<")) {
    return it;
  }
  const { "<<": from, ...out } = it;
  for (const source of [from].flat()) {
    if (isObj(source) && !seen.includes(source)) {
      for (const [key, v] of Object.entries(flat(source, [...seen, it]))) {
        if (!Object.hasOwn(out, key)) {
          out[key] = v;
        }
      }
    }
  }
  return out;
}

/** a declaration as quick-uvm gets it: its keys, and the values of its enumeration, also
 *  where a merge key brings them (`- { <<: *idle, name: gap }`) */
export function flatKnob(knob: QuvmKnob): QuvmKnob {
  const own = flat(knob as unknown as Obj);
  const values = isObj(own.enum) ? flat(own.enum) : own.enum;
  return (values === own.enum ? own : { ...own, enum: values }) as unknown as QuvmKnob;
}

/** Why a field cannot be given the type `key`, or null: it takes another one through a
 *  merge key, which stays whatever is written next to it. `knob`: the entry as it is. */
export function mergedType(knob: QuvmKnob | undefined, key: string, address: string, l10n: Texts = ENGLISH): string | null {
  const own = ["width", "type", "enum"];
  const rest = Object.fromEntries(Object.entries(isObj(knob) ? knob : {}).filter(([k]) => !own.includes(k)));
  const stays = own.find((k) => k !== key && Object.hasOwn(flat(rest), k));
  return stays
    ? l10n.t('Configuration field "{0}" takes its `{1}` through a YAML merge key (<<), and a field has one of `width`, `type`, `enum`. Write the field out in place first.', address, stays)
    : null;
}

/** who has a `knobs:`: a container of fields (`env`, `test`, an agent), or one test */
export type MergedOf = { container: string } | { test: string };

/** why nothing can be added to a `knobs:` that comes through a merge key */
export function mergedText(of: MergedOf, l10n: Texts = ENGLISH): string {
  return "test" in of
    ? l10n.t('Test "{0}" takes its `knobs:` through a YAML merge key (<<), and one written here would replace it. Write it out in place first.', of.test)
    : of.container === "env" || of.container === "test"
      ? l10n.t("The top-level `knobs:`, or the list in it, comes through a YAML merge key (<<), and one written here would replace it. Write it out in place first.")
      : l10n.t('Agent "{0}" takes its `knobs:` through a YAML merge key (<<), and one written here would replace it. Write it out in place first.', of.container);
}

/** ... where it does, or null: asked before the user is */
export function mergedWhy(config: QuvmConfig | null | undefined, of: MergedOf, l10n: Texts = ENGLISH): string | null {
  const top = (config ?? {}) as Obj;
  const named = (list: unknown, name: string): boolean =>
    entries(list).some(({ it }) => it.name === name && mergesIn(it, "knobs"));
  const merged =
    "test" in of
      ? named(top.tests, of.test)
      : of.container === "env" || of.container === "test"
        ? mergesIn(top, "knobs") || (isObj(top.knobs) && mergesIn(top.knobs, of.container))
        : named(top.agents, of.container);
  return merged ? mergedText(of, l10n) : null;
}

/** the name of the DUT, as quick-uvm names the bench's classes after it */
const dutOf = (config: QuvmConfig | null | undefined): string => {
  const project = config?.project?.name;
  return isText(config?.dut?.name) ? config.dut.name : isText(project) ? project : "";
};

/**
 * The configuration fields of this bench: of its environment, its agents and its tests,
 * of each composed block and of its agents. `blocks` are the blocks' configurations by
 * subenv name and the VIP agents' by `vipKey`, as far as the host read them.
 */
export function knobView(config: QuvmConfig | null | undefined, blocks?: Blocks | null): KnobView {
  const view: KnobView = { containers: [], fields: new Map(), unread: [] };
  const add = (c: Omit<KnobContainer, "fields">, list: unknown): void => {
    const fields = fieldsOf(list, c.name);
    view.containers.push({ ...c, fields });
    fields.forEach((f) => view.fields.set(f.address, f));
  };
  const named = (cfg: QuvmConfig): { a: QuvmAgent & { name: string }; i: number }[] => {
    const all = entries(cfg.agents).map(({ it, at }) => ({ a: it as unknown as QuvmAgent & { name: string }, i: at }));
    return all.filter(({ a }) => isText(a.name) && all.filter((o) => o.a.name === a.name).length === 1);
  };
  const walk = (cfg: QuvmConfig, above: string, prefix: string, file?: string, sub?: number): void => {
    const top = above === "";
    const from = top ? "here" : "block";
    const dut = dutOf(cfg);
    const env = top ? "env" : above.slice(0, -1);
    const own = isObj(cfg.knobs) ? cfg.knobs : {};
    const listMerged = (key: string): boolean => mergesIn(cfg as Obj, "knobs") || mergesIn(own, key);
    const cls = (sfx: string): string | null => (dut ? `${prefix}${dut}${sfx}` : null);
    const agents = named(cfg);
    /** of a block whose classes get a prefix: what the class is, or names, under it */
    const here = (...names: unknown[]): Pick<KnobContainer, "sub" | "has"> =>
      sub !== undefined && prefix ? { sub, has: names.filter(isText).map((n) => prefix + n) } : {};
    add(
      {
        name: env, kind: "env", from, file, cls: cls("_env_cfg"), ...(top ? { at: ["knobs", "env"] } : {}),
        ...here(`${dut}_env_cfg`, ...agents.map(({ a }) => `${a.name}_cfg`)),
      },
      own.env
    );
    if (listMerged("env")) {
      view.unread.push(env);
    }
    for (const { a, i } of agents) {
      const name = above + a.name;
      const read = vip(a) ? (top ? mappings<QuvmAgent>(blocks?.[vipKey(a.name)]?.agents)[0] : undefined) : a;
      if (!read) {
        view.unread.push(name);
        continue;
      }
      if (mergesIn(read as unknown as Obj, "knobs")) {
        view.unread.push(name);
      }
      add(
        {
          name, kind: "agent", from: vip(a) ? "vip" : from, file: vip(a) ? String(a.from_vip) : file,
          cls: `${prefix}${a.name}_cfg`, ...(top && !vip(a) ? { at: ["agents", i, "knobs"] } : {}),
          ...here(`${a.name}_cfg`, a.interface),
        },
        read.knobs
      );
    }
    const subs = entries(cfg.subenvs).filter(({ it }) => isText(it.name));
    for (const { it: s, at } of subs) {
      const name = `${above}${String(s.name)}`;
      const block = top && subs.filter((o) => o.it.name === s.name).length === 1 ? blocks?.[String(s.name)] : undefined;
      // (a file being typed: what it does not say yet is not "no field")
      if (!isObj(block) || !isText((block as QuvmConfig).dut?.name) || (block as QuvmConfig).partial) {
        view.unread.push(name);
        continue;
      }
      type Sub = Parameters<typeof blockPrefix>[0];
      const all = subs.map((o) => o.it as Sub);
      walk(block as QuvmConfig, `${name}.`, prefix + blockPrefix(s as Sub, all), isText(s.config) ? s.config : undefined, at);
    }
    if (top) {
      add({ name: "test", kind: "test", from, cls: cls("_test_cfg"), at: ["knobs", "test"] }, own.test);
      if (listMerged("test")) {
        view.unread.push("test");
      }
    }
  };
  if (isObj(config)) {
    walk(config as QuvmConfig, "", "");
  }
  return view;
}

/** whether `address` may be a field of something that was not read */
const unknownAt = (view: KnobView, address: string): boolean =>
  view.unread.some((p) => address.startsWith(`${p}.`));

/** the configuration with the fields of one of its own containers edited: what an input
 *  box or the panel asks the rule about before anything is written */
export function withFields(
  config: QuvmConfig,
  container: string,
  edit: (list: readonly QuvmKnob[]) => QuvmKnob[]
): QuvmConfig {
  const list = (v: unknown): QuvmKnob[] => edit((Array.isArray(v) ? v : []).map((k: unknown) => (isObj(k) ? flatKnob(k as unknown as QuvmKnob) : (k as QuvmKnob))));
  if (container === "env" || container === "test") {
    const own = isObj(config.knobs) ? config.knobs : {};
    return { ...config, knobs: { ...own, [container]: list(own[container]) } };
  }
  const agents = Array.isArray(config.agents) ? config.agents : [];
  return { ...config, agents: agents.map((a) => (a?.name === container ? { ...a, knobs: list(a.knobs) } : a)) };
}

/** What is typed for the values of an enumeration: `slow, fast`, each with its number or
 *  without (then the next one, as in SystemVerilog). `have`: the values that are there.
 *  null: no such list; a text: this name twice. What is wrong with a name or a number is
 *  `knobProblems`' to say. */
export function parseKnobValues(
  typed: string,
  have: Readonly<Record<string, number>> = {}
): Record<string, number | string> | string | null {
  const out: Record<string, number | string> = {};
  let next = Math.max(-1, ...Object.values(have).map(Number).filter(Number.isInteger)) + 1;
  for (const part of typed.trim().replace(/,\s*$/, "").split(",")) {
    const m = /^\s*([^\s=]+)\s*(?:=\s*(\S+)\s*)?$/.exec(part);
    if (!m) {
      return null;
    }
    const [, name, number] = m;
    if (Object.hasOwn(have, name) || Object.hasOwn(out, name)) {
      return name;
    }
    out[name] = number === undefined ? next : /^\d+$/.test(number) ? Number(number) : number;
    next = Number(out[name]) + 1;
  }
  return out;
}

// ------------------------------------------------- where an address is used

/** what stands before an address in the key of a run's plusargs */
export const RUN_PREFIX = "knob.";

export interface KnobUse {
  /** the test, or the run of the regression */
  test?: string;
  run?: string;
  address: string;
  value: unknown;
  at: Path;
  /** a run's: it has no other plusarg */
  only?: boolean;
  /** it comes through a merge key (`<<`), so it stands elsewhere than at `at` */
  merged?: true;
}

/** the runs of the regression, each with its index */
const runsOf = (config: QuvmConfig | null | undefined): { it: Obj; at: number }[] => {
  const regress: unknown = config?.regress;
  return isObj(regress) ? entries(regress.runs) : [];
};

/** the values under `key` of a test or a run, those of a merge key included */
function valuesOf(it: Obj, key: string): Obj {
  const values = flat(it)[key];
  return isObj(values) ? flat(values) : {};
}

/** The values the tests and the runs give to a field that no field of another kind could
 *  take, whatever its width or its names: a name where numbers are wanted, or a number
 *  where names are. Asked before the questions a new type brings. Only the values the
 *  field takes now: one that is refused already does not stand in the way of a repair. */
export function knobMisfits(config: QuvmConfig | null | undefined, address: string, kind: string): KnobUse[] {
  const wide = formOf(kind === "int" ? {} : { width: 64 });
  const now = knobView(config).fields.get(address)?.form;
  return knobUses(config).filter(
    (u) => u.address === address && !!now && knobValue(now, u.value) !== null && (kind === "enum" ? typeof u.value !== "string" || !isSvName(u.value) : knobValue(wide, u.value) === null)
  );
}

/** every value the tests and the regression's runs give to a field */
export function knobUses(config: QuvmConfig | null | undefined): KnobUse[] {
  const out: KnobUse[] = [];
  /** where a value stands: in the entry itself, or merged into it */
  const place = (it: Obj, path: Path, key: string, name: string): Pick<KnobUse, "at" | "merged"> =>
    Object.hasOwn(it, key) && isObj(it[key]) && Object.hasOwn(it[key], name) ? { at: [...path, key, name] } : { at: path, merged: true };
  for (const { it: t, at } of entries(config?.tests)) {
    for (const [address, value] of Object.entries(valuesOf(t, "knobs"))) {
      out.push({ test: String(t.name ?? ""), address, value, ...place(t, ["tests", at], "knobs", address) });
    }
  }
  for (const { it: r, at } of runsOf(config)) {
    const all = Object.entries(valuesOf(r, "plusargs"));
    for (const [key, value] of all) {
      if (key.startsWith(RUN_PREFIX)) {
        out.push({
          run: String(r.name ?? ""), address: key.slice(RUN_PREFIX.length), value,
          ...place(r, ["regress", "runs", at], "plusargs", key), only: all.length === 1,
        });
      }
    }
  }
  return out;
}

/**
 * Whether an address is one of an agent's, or of a block's. One that is called `env` or
 * `test` (which quick-uvm refuses, next to fields) shares its name with the addresses of
 * the environment or of the tests: its own are those of the fields it declares and the
 * list of that name does not.
 */
export function addressesOf(
  config: QuvmConfig | null | undefined,
  name: string,
  blocks?: Blocks | null
): (address: string) => boolean {
  const under = (address: string): boolean => address.startsWith(`${name}.`);
  if (name !== "env" && name !== "test") {
    return (address) => address === name || under(address);
  }
  const names = (list: unknown): string[] => entries(list).map(({ it }) => String(it.name));
  const top = config?.knobs as Obj | undefined;
  const theirs = names(isObj(top) ? top[name] : undefined);
  const agent = mappings<QuvmAgent>(config?.agents).find((a) => a.name === name);
  const read = agent && vip(agent) ? mappings<QuvmAgent>(blocks?.[vipKey(name)]?.agents)[0] : agent;
  const block = agent ? undefined : blocks?.[name];
  const own = agent ? read?.knobs : isObj(block?.knobs) ? block.knobs.env : undefined;
  const known = agent ? read !== undefined : isObj(block) && !block.partial;
  return (address) => {
    const rest = address.slice(name.length + 1);
    return under(address) && !theirs.includes(rest) && ((!agent && rest.includes(".")) || !known || names(own).includes(rest));
  };
}

/** what goes with a field (`jb.idle_cycles`), or with a whole agent (`addressesOf`): the
 *  tests and the runs that lose a value, and the runs that had nothing else and go too */
export function knobCascade(
  config: QuvmConfig | null | undefined,
  address: string | ((address: string) => boolean)
): { tests: string[]; runs: string[]; removedRuns: string[] } {
  const of = typeof address === "function" ? address : (a: string): boolean => a === address;
  const uses = knobUses(config).filter((u) => of(u.address));
  const out = { tests: [...new Set(uses.flatMap((u) => (u.test !== undefined ? [u.test] : [])))], runs: [] as string[], removedRuns: [] as string[] };
  for (const { it: r } of runsOf(config)) {
    const keys = Object.keys(valuesOf(r, "plusargs"));
    const gone = keys.filter((k) => k.startsWith(RUN_PREFIX) && of(k.slice(RUN_PREFIX.length)));
    if (gone.length) {
      (gone.length === keys.length ? out.removedRuns : out.runs).push(String(r.name ?? ""));
    }
  }
  return out;
}

/** where the file says something only a quick-uvm with `knobs:` reads (an empty key
 *  included: an older one refuses the key itself), or null */
export function firstKnobKey(config: QuvmConfig | null | undefined): Path | null {
  if (!isObj(config)) {
    return null;
  }
  if ("knobs" in config) {
    return ["knobs"];
  }
  const has = (list: unknown, key: string): Path | null => {
    const hit = entries(list).find(({ it }) => "knobs" in it);
    return hit ? [key, hit.at, "knobs"] : null;
  };
  return (
    has((config as QuvmConfig).agents, "agents") ??
    has((config as QuvmConfig).tests, "tests") ??
    knobUses(config as QuvmConfig)[0]?.at ??
    null
  );
}

// ------------------------------------------------- what quick-uvm refuses

export type KnobWhy =
  /** `knobs:` is no list of fields where one belongs (`container`) */
  | "list"
  /** the top-level `knobs:` is not its two lists */
  | "top"
  /** an entry with no field in it, or a key no field has (`name`) */
  | "entry"
  | "key"
  /** the name of a field (`name`): not a SystemVerilog name */
  | "name"
  /** not exactly one of width, type, enum */
  | "one-of"
  | "width"
  | "type"
  | "enum"
  /** a value of an enumeration: its name, its number, one number twice (`by`) */
  | "label"
  | "label-number"
  | "label-again"
  | "default"
  | "description"
  /** the class has the name already (`by`: as the type of that field) */
  | "taken"
  | "twice"
  | "uvm"
  | "uvm-value"
  /** a value named like a field (`by`), or in two enumerations of the class (`by`) */
  | "label-field"
  | "label-two"
  /** a value that a port's `enum:` has with another number (`by`: the port) */
  | "port-value"
  /** a VIP has no environment and no tests */
  | "vip"
  /** an agent, or a block, named `env` or `test`; an instance of an agent named `test` */
  | "word"
  /** another generated file (`by`) has the name of one these fields bring; or a value of
   *  a port's enumeration has it (`by`: the port, `cls`: its agent) */
  | "file"
  | "port-class"
  /** a test's `knobs:` is no mapping; an address with a mapping under it */
  | "values"
  | "nested"
  /** no such field; `hint`: what was meant */
  | "no-field"
  | "value"
  /** the key `knob` with no address, or an address without `knob.` before it (`address`
   *  absent: the installed quick-uvm has no fields) */
  | "run-key";

export interface KnobProblem {
  why: KnobWhy;
  at: Path;
  /** about the key of `at`, not its value */
  onKey?: boolean;
  container?: string;
  field?: string;
  name?: string;
  by?: string;
  /** what a value must be */
  range?: string;
  /** what was written; absent: nothing */
  got?: string;
  /** YAML read `on`, `off`, `yes` or `no` as a boolean */
  bool?: boolean;
  address?: string;
  hint?: "knob" | "env" | "test";
  test?: string;
  run?: string;
  /** there is no field in this bench at all */
  none?: boolean;
  cls?: string;
}

const KEYS = ["name", "width", "type", "enum", "default", "description"];

/** what every configuration class has from `uvm_object` and from the language
 *  (`_UVM_OBJECT_MEMBERS`) */
export const UVM_OBJECT_MEMBERS: ReadonlySet<string> = new Set(
  `
    __m_uvm_field_automation __m_uvm_status_container clone compare constraint_mode
    convert2string copy create do_compare do_copy do_execute_op do_pack do_print
    do_record do_unpack get_full_name get_inst_count get_inst_id get_name
    get_object_type get_randstate get_type get_type_name get_uvm_seeding
    m_get_report_object m_inst_count m_inst_id m_leaf_name m_pack m_unpack_post
    m_unpack_pre m_unsupported_set_local pack pack_bytes pack_ints pack_longints
    post_randomize pre_randomize print rand_mode randomize record reseed set_int_local
    set_local set_name set_object_local set_randstate set_string_local set_uvm_seeding
    sprint srandom type_id type_name unpack unpack_bytes unpack_ints unpack_longints
    use_uvm_seeding
  `.trim().split(/\s+/)
);
/** the values of UVM's own enumerations with no `UVM_` before them (`_UVM_ENUM_VALUES`) */
export const UVM_ENUM_VALUES: ReadonlySet<string> = new Set(
  `
    BODY CREATED ENDED FINISHED POST_BODY POST_START PRE_BODY PRE_START SEQ_ARB_FIFO
    SEQ_ARB_RANDOM SEQ_ARB_STRICT_FIFO SEQ_ARB_STRICT_RANDOM SEQ_ARB_USER
    SEQ_ARB_WEIGHTED STOPPED BEGIN_REQ BEGIN_RESP END_REQ END_RESP UNINITIALIZED_PHASE
  `.trim().split(/\s+/)
);

/** a value as the file has it, on one line (one that is an alias of what it stands in
 *  has no end) */
export function shown(v: unknown): string {
  if (v === null || typeof v !== "object") {
    return String(v);
  }
  if ("source" in v && Object.keys(v).length === 1) {
    return String(v.source); // (a date: `asRead`)
  }
  try {
    return JSON.stringify(v);
  } catch {
    return "…";
  }
}

type Draft = Omit<KnobProblem, "at"> & { at?: Path };

/** whether a name is a word that YAML read as a boolean (`readAsBoolean`) */
const asBoolean = (name: unknown): { bool?: true } => (/ \(a YAML boolean\)$/.test(String(name)) ? { bool: true } : {});

/** what is wrong with the width, type or enumeration of a declaration */
function formProblems(k: Obj): Draft[] {
  const given = ["width", "type", "enum"].filter((key) => there(k[key]));
  if (given.length !== 1) {
    return [{ why: "one-of", got: given.join(", ") || undefined }];
  }
  const key = given[0];
  if (key === "width") {
    const n = whole(k.width);
    return typeof n === "bigint" && n >= 1n && n <= 64n ? [] : [{ why: "width", got: shown(k.width), at: [key] }];
  }
  if (key === "type") {
    return k.type === "int" ? [] : [{ why: "type", got: shown(k.type), at: [key] }];
  }
  if (!isObj(k.enum) || !Object.keys(k.enum).length) {
    return [{ why: "enum", at: [key] }];
  }
  const out: Draft[] = [];
  const seen = new Map<bigint, string>();
  for (const [name, v] of Object.entries(k.enum)) {
    const at: Path = [key, name];
    if (!isSvName(name)) {
      out.push({ why: "label", name, at, onKey: true, ...asBoolean(name) });
    }
    const n = whole(v);
    if (typeof n !== "bigint" || n < 0n || n > INT_HIGH) {
      out.push({ why: "label-number", name, at, ...(there(v) ? { got: shown(v) } : {}) });
    } else if (seen.has(n)) {
      out.push({ why: "label-again", name, by: seen.get(n), got: String(n), at });
    } else {
      seen.set(n, name);
    }
  }
  return out;
}

// a comment that reads like the marker of a section of the user's code
// (`_reads_like_a_marker`, quick_uvm/merger.py), in the lines the class has it in
const MARKER = /(?:\/\/|#)\s*pragma\s+quickuvm\s+custom\s+\S+\s+(?:begin|end)(?!\S)/i;
const MARKER_OPENS = /^\s*(?:\/\/|#)\s*pragma\s+quickuvm/i;
const MARKER_TYPO = /^\s*(?:\/\/|#)\s*(\S+)\s+(\S+)\s+(\S+)\s+\S+\s+(?:begin|end)\s*$/i;
function readsLikeMarker(k: Obj, form: KnobForm, value: string): boolean {
  const words = String(k.description).split(/\s+/).filter(Boolean);
  const type =
    form.kind === "int" ? "int" : form.kind === "enum" ? `${String(k.name)}_e` : form.width > 1 ? `bit [${form.width - 1}:0]` : "bit";
  const field = `${type} ${String(k.name)} = ${form.kind === "width" ? `${form.width}'d` : ""}${value};`;
  const lines: string[] = [];
  if (field.length + words.join(" ").length <= 93) {
    lines.push(`${field}  // ${words.join(" ")}`);
  } else {
    for (const w of words) {
      const last = lines[lines.length - 1];
      if (last !== undefined && last.length + 1 + w.length <= 95) {
        lines[lines.length - 1] = `${last} ${w}`;
      } else {
        lines.push(`// ${w}`);
      }
    }
  }
  return lines.some((line) => {
    const typo = MARKER_TYPO.exec(line);
    return (
      MARKER.test(line) ||
      MARKER_OPENS.test(line) ||
      (typo !== null && ["pragma", "quickuvm", "custom"].filter((w, i) => typo[i + 1].toLowerCase() === w).length >= 2)
    );
  });
}

/** what quick-uvm refuses in one declaration, whatever stands around it */
function declarationProblems(it: unknown): Draft[] {
  if (!isObj(it)) {
    return [{ why: "entry", ...(there(it) ? { got: shown(it) } : {}) }];
  }
  const out: Draft[] = Object.keys(it)
    .filter((key) => !KEYS.includes(key))
    .map((key) => ({ why: "key", name: key, at: [key], onKey: true }));
  if (typeof it.name !== "string" || !isSvName(it.name)) {
    out.push({ why: "name", ...(there(it.name) ? { at: ["name"], name: shown(it.name), ...asBoolean(it.name) } : {}) });
  }
  const form = formProblems(it);
  out.push(...form);
  if (!form.length && (!there(it.default) || knobValue(formOf(it), it.default) === null)) {
    const had = there(it.default);
    out.push({
      why: "default", range: knobRange(formOf(it)), at: had ? ["default"] : [],
      ...(had ? { got: shown(it.default) } : {}),
      ...(typeof it.default === "boolean" ? { bool: true } : {}),
    });
  }
  const value = form.length ? null : knobValue(formOf(it), it.default);
  if (
    there(it.description) &&
    (typeof it.description !== "string" || (isText(value) && readsLikeMarker(it, formOf(it), value)))
  ) {
    out.push({ why: "description", at: ["description"], ...(typeof it.description === "string" ? {} : { got: shown(it.description) }) });
  }
  return out;
}

/** the names of one class's fields, each against the rest of the class. `has`: what the
 *  class declares or names besides what every `uvm_object` has */
function nameProblemsOf(list: unknown, has: ReadonlySet<string>): { i: number; p: Draft }[] {
  const out: { i: number; p: Draft }[] = [];
  const own = entries(list).filter(({ it }) => typeof it.name === "string" && isSvName(it.name));
  const names = own.map(({ it }) => it.name as string);
  const labelsOf = (k: Obj): string[] => (isObj(k.enum) ? Object.keys(k.enum) : []);
  const typedefs = new Map(own.filter(({ it }) => labelsOf(it).length).map(({ it }) => [`${String(it.name)}_e`, String(it.name)]));
  const labels = new Map<string, string>();
  const taken = (name: string): Draft | null =>
    UVM_OBJECT_MEMBERS.has(name) || has.has(name)
      ? { why: "taken", name }
      : /^uvm_/i.test(name)
        ? { why: "uvm", name }
        : typedefs.has(name)
          ? { why: "taken", name, by: typedefs.get(name) }
          : null;
  own.forEach(({ it, at: i }, nth) => {
    const field = it.name as string;
    if (names.indexOf(field) < nth) {
      out.push({ i, p: { why: "twice", name: field, at: ["name"] } });
      return;
    }
    const mine = taken(field);
    if (mine) {
      out.push({ i, p: { ...mine, at: ["name"] } });
    }
    for (const label of labelsOf(it).filter(isSvName)) {
      const p: Draft | null =
        taken(label) ??
        (UVM_ENUM_VALUES.has(label)
          ? { why: "uvm-value", name: label }
          : names.includes(label)
            ? { why: "label-field", name: label, by: label }
            : labels.has(label)
              ? { why: "label-two", name: label, by: labels.get(label) }
              : null);
      if (p) {
        out.push({ i, p: { ...p, at: ["enum", label], onKey: true } });
      }
      labels.set(label, labels.get(label) ?? field);
    }
  });
  return out;
}

/** what the configuration class of the environment declares or names */
function envNames(config: QuvmConfig, blocks: Blocks | null | undefined, testFields: boolean): Set<string> {
  const dut = dutOf(config);
  const has = new Set<string>(dut ? [`${dut}_env_cfg`] : []);
  const agents = mappings<QuvmAgent>(config.agents).filter((a) => isText(a.name));
  if (isComposition(config)) {
    type Sub = Parameters<typeof blockPrefix>[0];
    const subs = mappings<Sub>(config.subenvs).filter((s) => isText(s.name));
    for (const s of subs) {
      has.add(`${s.name}_cfg`);
      const of = dutOf(blocks?.[s.name]);
      if (of) {
        has.add(`${blockPrefix(s, subs)}${of}_env_cfg`);
      }
    }
    agents.forEach((a) => has.add(`${a.name}_cfg_h`).add(`${a.name}_cfg`));
  } else {
    const copies = agents.flatMap((a) => [
      ...(Number(a.replicas ?? 1) > 1 ? Array.from({ length: Math.min(Number(a.replicas), 1024) }, (_, i) => [a.name, `${a.name}_${i}`]) : []),
      ...mappings<{ name?: string }>(a.instances).map((v) => [a.name, v.name]),
    ]);
    (copies.length ? copies.flat() : agents.map((a) => a.name)).forEach((n) => has.add(`${n}_cfg`));
  }
  if (testFields && dut) {
    has.add("test_cfg").add(`${dut}_test_cfg`);
  }
  const rm: unknown = config.register_model;
  if (isObj(rm)) {
    has.add("reg_model");
    if (isText(rm.block)) {
      has.add(rm.block);
    }
  }
  return has;
}

/** the values of the enumerations of ports: [label, number, port, agent, from a VIP] */
function portValues(config: QuvmConfig, blocks: Blocks | null | undefined): [string, string, string, string, boolean][] {
  const out: [string, string, string, string, boolean][] = [];
  const member = (p: Obj, port: string, agent: string, ref: boolean): void => {
    for (const [label, v] of isObj(p.enum) ? Object.entries(p.enum) : []) {
      const n = whole(v);
      if (typeof n === "bigint") {
        out.push([label, String(n), port, agent, ref]);
      }
    }
    mappings<Obj>(p.struct).forEach((m) => member(m, port, agent, ref));
  };
  const agents = (cfg: QuvmConfig, top: boolean): void => {
    for (const a of mappings<QuvmAgent>(cfg.agents).filter((x) => isText(x.name))) {
      const read = vip(a) ? (top ? mappings<QuvmAgent>(blocks?.[vipKey(a.name as string)]?.agents)[0] : undefined) : a;
      const ports: unknown = read?.ports;
      for (const side of ["inputs", "outputs"]) {
        mappings<Obj>(isObj(ports) ? ports[side] : undefined).forEach((p) =>
          member(p, String(p.name), String(a.name), vip(a))
        );
      }
    }
  };
  agents(config, true);
  mappings<{ name?: unknown }>(config.subenvs).forEach((s) => {
    const block = isText(s.name) ? blocks?.[s.name] : undefined;
    if (isObj(block)) {
      agents(block as QuvmConfig, false);
    }
  });
  return out;
}

/** who else writes a file named like one the fields bring (`<dut>_plusargs`, the class
 *  that reads the command line; `<dut>_test_cfg`, the tests' fields) */
function fileProblems(config: QuvmConfig, testFields: boolean): Omit<KnobProblem, "at">[] {
  const dut = dutOf(config);
  if (!dut || config.kind === "vip") {
    return [];
  }
  const owners: [string, unknown][] = [
    ...mappings<Obj>(config.tests).map((t): [string, unknown] => ["test", t.name]),
    ...mappings<Obj>(config.virtual_sequences).map((v): [string, unknown] => ["virtual sequence", v.name]),
    ...mappings<QuvmAgent>(config.agents).filter((a) => !vip(a)).flatMap((a): [string, unknown][] => [
      ...mappings<Obj>(a.sequences).map((q): [string, unknown] => ["sequence", q.name]),
      ["sequence item", a.sequence_item],
      ...(isText(a.name) ? agentGeneratedNames(a.name).slice(0, 8).map((n): [string, unknown] => ["agent", n]) : []),
    ]),
  ];
  return [`${dut}_plusargs`, ...(testFields ? [`${dut}_test_cfg`] : [])].flatMap((name) =>
    owners
      .filter(([, n]) => isText(n) && sameFileName(n, name))
      .map(([by]): Omit<KnobProblem, "at"> => ({ why: "file", name, by }))
  );
}

/** the values of the ports' enumerations that are the name of a class the fields bring,
 *  where both are in one package, or one imports both (a composition has its
 *  `<dut>_test_cfg` in the package that uses it, so nothing meets it there) */
function portClassProblems(config: QuvmConfig, testFields: boolean): (Omit<KnobProblem, "at"> & { at: Path })[] {
  const dut = dutOf(config);
  const flat = config.layout !== "packaged";
  const made = [...(flat ? [`${dut}_plusargs`] : []), ...(testFields ? [`${dut}_test_cfg`] : [])];
  if (!dut || config.kind === "vip" || isComposition(config)) {
    return [];
  }
  const labels = (p: Obj): string[] => [
    ...(isObj(p.enum) ? Object.keys(p.enum) : []),
    ...mappings<Obj>(p.struct).flatMap(labels),
  ];
  return entries(config.agents).flatMap(({ it: a, at }) =>
    vip(a as QuvmAgent)
      ? []
      : ["inputs", "outputs"].flatMap((side) =>
          entries(isObj(a.ports) ? a.ports[side] : undefined).flatMap(({ it: p, at: i }) =>
            labels(p)
              .filter((label) => made.includes(label))
              .map((name) => ({
                why: "port-class" as const, name, by: String(p.name), cls: String(a.name),
                at: ["agents", at, "ports", side, i],
              }))
          )
        )
  );
}

/** no field at `address`: what quick-uvm says of it, or null where it may be one that
 *  was not read */
function noField(view: KnobView, config: QuvmConfig, address: string): Pick<KnobProblem, "why" | "address" | "hint" | "none" | "name"> | null {
  const bare = address.replace(/^(?:knob\.)+/, "");
  if (bare !== address && view.fields.has(bare)) {
    return { why: "no-field", address, hint: "knob", name: bare };
  }
  const path = address.split(".");
  const word = path[path.length - 2];
  const block = path.slice(0, -2).join(".");
  const known = view.containers.some((c) => c.name === block && c.kind === "env" && c.from === "block");
  const reserved = (word === "env" || word === "test") && block !== "";
  const sub = (name: string): boolean => mappings<{ name?: unknown }>(config.subenvs).some((s) => s.name === name);
  if (reserved && (known || sub(block))) {
    return { why: "no-field", address, hint: word, name: word === "env" ? `${block}.${path[path.length - 1]}` : block };
  }
  // below a block that was not read, no address has such a part either; whether a block or
  // an agent stands before it is not known, so nothing is advised
  return !(reserved && sub(path[0])) && unknownAt(view, address) ? null : { why: "no-field", address, none: view.fields.size === 0 && !view.unread.length };
}

/**
 * What quick-uvm refuses about the declared fields of this configuration and about the
 * values its tests and runs give them. The first ones of a field hide what follows from
 * them: of a field whose declaration is refused, no value is judged.
 *
 * Silent about what was not read (`blocks`), and about a file that says nothing of
 * fields. Whether the installed quick-uvm has the key (`declaresKnobs`) decides one
 * thing only: a run's key that no plusarg can have is refused by an older one too, but
 * `knob.<address>`, the advice, is then refused as well.
 */
export function knobProblems(config: QuvmConfig | null | undefined, blocks?: Blocks | null): KnobProblem[] {
  if (!isObj(config)) {
    return [];
  }
  const cfg = config as QuvmConfig;
  const out: KnobProblem[] = [];
  const say = (p: Draft & { at: Path }): void => void out.push(p as KnobProblem);
  const isVip = cfg.kind === "vip";

  // ---- the declarations
  const list = (v: unknown, at: Path, container: string, has: ReadonlySet<string>, cls: string): void => {
    if (v === undefined || (isObj(v) && !Object.keys(v).length)) {
      return; // (`{}` is taken for an empty list)
    }
    if (!Array.isArray(v)) {
      say({ why: "list", container, at });
      return;
    }
    v.forEach((it: unknown, i) => {
      const field = isObj(it) && isText(it.name) ? it.name : undefined;
      for (const p of declarationProblems(it)) {
        say({ ...p, container, field, at: [...at, i, ...(p.at ?? [])] });
      }
    });
    for (const { i, p } of nameProblemsOf(v, has)) {
      say({ ...p, container, cls, field: String((v[i] as Obj).name), at: [...at, i, ...(p.at ?? [])] });
    }
  };
  const top: unknown = cfg.knobs;
  const own = isObj(top) ? top : {};
  const testFields = entries(own.test).length > 0;
  if (top !== undefined) {
    if (isObj(top) ? Object.keys(top).some((k) => k !== "env" && k !== "test") : !(Array.isArray(top) && !top.length)) {
      say({ why: "top", at: ["knobs"] });
    } else if (isVip && ["env", "test"].some((k) => entries(own[k]).length)) {
      say({ why: "vip", at: ["knobs"] });
    } else {
      const dut = dutOf(cfg);
      list(own.env, ["knobs", "env"], "env", envNames(cfg, blocks, testFields), `${dut}_env_cfg`);
      list(own.test, ["knobs", "test"], "test", new Set(dut ? [`${dut}_test_cfg`] : []), `${dut}_test_cfg`);
    }
  }
  for (const { it: a, at } of entries(cfg.agents)) {
    if (vip(a as QuvmAgent)) {
      if ("knobs" in a) {
        say({ why: "vip", container: String(a.name ?? ""), at: ["agents", at, "knobs"] });
      }
      continue;
    }
    const params = mappings<Obj>(a.parameters).map((p) => String(p.name));
    const cls = `${String(a.name)}_cfg`;
    list(a.knobs, ["agents", at, "knobs"], String(a.name ?? ""), new Set(["is_active", "vif", cls, String(a.interface), ...params]), cls);
  }

  const view = knobView(cfg, blocks);
  // ---- a value with the name of a port's value, and another number
  const ports = portValues(cfg, blocks);
  for (const c of view.containers.filter((x) => x.from !== "block")) {
    c.fields.forEach((f) => {
      const values = isObj(f.knob.enum) ? Object.entries(f.knob.enum) : [];
      for (const [label, v] of values) {
        const n = whole(v);
        const hit = ports.find(([l, other, , , ref]) => l === label && typeof n === "bigint" && other !== String(n) && !(ref && c.from === "vip"));
        if (!hit || typeof n !== "bigint") {
          continue;
        }
        say({
          why: "port-value", container: c.name, field: f.name, name: label, got: String(n), range: hit[1],
          by: hit[2], cls: hit[3], onKey: true,
          at: c.at ? [...c.at, f.index, "enum", label] : ["agents"],
        });
      }
    });
  }
  // ---- a name that the class of a block has only here, where it gets a prefix
  for (const c of view.containers) {
    const has = new Set(c.has);
    for (const { name, knob } of has.size ? c.fields : []) {
      const names = [name, ...(isObj(knob.enum) ? Object.keys(knob.enum) : [])].filter((n) => has.has(n));
      names.forEach((n) => say({ why: "taken", container: c.name, field: name, name: n, cls: c.cls ?? "", at: ["subenvs", c.sub as number] }));
    }
  }
  // ---- the two words an address begins with, and the files the fields bring
  if (testFields) {
    for (const { it: a, at } of entries(cfg.agents)) {
      entries(a.instances).filter(({ it }) => it.name === "test").forEach(({ at: i }) =>
        say({ why: "word", name: "test", by: "instance", at: ["agents", at, "instances", i, "name"] })
      );
    }
  }
  // (a value for something below such a block: there is a field there, read or not)
  if (view.fields.size || knobUses(cfg).some((u) => /^(env|test)\.[^.]+\./.test(u.address))) {
    for (const [key, what] of [["agents", "agent"], ["subenvs", "block"]] as const) {
      for (const { it, at } of entries((cfg as Obj)[key])) {
        if (it.name === "env" || it.name === "test") {
          say({ why: "word", name: it.name, by: what, at: [key, at, "name"] });
        }
      }
    }
  }
  if (view.fields.size) {
    fileProblems(cfg, testFields).forEach((p) => say({ ...p, at: firstKnobKey(cfg) ?? [] }));
    portClassProblems(cfg, testFields).forEach(say);
  }
  if (isVip) {
    return out; // its tests and its regression are refused as such
  }

  // ---- the values
  const judge = (u: KnobUse): void => {
    const who = u.run !== undefined ? { run: u.run } : { test: u.test };
    const f = view.fields.get(u.address);
    if (!f) {
      const p = noField(view, cfg, u.address);
      if (p) {
        say({ ...p, ...who, at: u.at, onKey: true });
      }
      return;
    }
    if (f.form && (!there(u.value) || knobValue(f.form, u.value) === null)) {
      say({
        why: "value", address: u.address, range: knobRange(f.form), ...who, at: u.at,
        ...(there(u.value) ? { got: shown(u.value) } : {}),
        ...(f.form.kind === "enum" && typeof u.value === "boolean" ? { bool: true } : {}),
      });
    }
  };
  for (const { it: t, at } of entries(cfg.tests)) {
    const values = t.knobs;
    if (values === undefined || (Array.isArray(values) && !values.length)) {
      continue;
    }
    if (!isObj(values)) {
      say({ why: "values", test: String(t.name ?? ""), at: ["tests", at, "knobs"] });
      continue;
    }
    for (const [address, value] of Object.entries(flat(values))) {
      if (isObj(value) || Array.isArray(value)) {
        say({ why: "nested", test: String(t.name ?? ""), address, at: ["tests", at, "knobs", address], onKey: true });
      }
    }
  }
  // (a composition has no `regress:`: quick-uvm refuses that, whatever its runs say)
  knobUses(cfg)
    .filter((u) => (u.run !== undefined ? !isComposition(cfg) : !(isObj(u.value) || Array.isArray(u.value))))
    .forEach(judge);
  for (const { it: r, at } of isComposition(cfg) ? [] : runsOf(cfg)) {
    for (const key of Object.keys(valuesOf(r, "plusargs"))) {
      const address = key.replace(/^knobs?\./i, "");
      if (/^\+/.test(key) && /^\+knobs?(\.|$)/i.test(key)) {
        say({
          why: "run-key", run: String(r.name ?? ""), name: key, at: ["regress", "runs", at, "plusargs", key], onKey: true,
          ...(declaresKnobs() && /\./.test(key) ? { address: address.replace(/^\+knobs?\./i, "") } : {}),
        });
      } else if (key === "knob" ? view.fields.size > 0 : !key.startsWith(RUN_PREFIX) && /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)+$/.test(address)) {
        say({
          why: "run-key", run: String(r.name ?? ""), name: key, at: ["regress", "runs", at, "plusargs", key], onKey: true,
          ...(key !== "knob" && declaresKnobs() ? { address } : {}),
        });
      }
    }
  }
  return out;
}

/** What an edit renames: a container or a field (`jb`, `jb.idle`: what an address begins
 *  with), or, `of` a field, one value of its enumeration. */
export interface KnobRename {
  from: string;
  to: string;
  of?: string;
}

/** what a problem is about, as an address */
const placeOf = (p: KnobProblem): string =>
  p.address ?? [p.container, p.field].filter((x) => x !== undefined && x !== "").join(".");

/**
 * What tells one problem from another across an edit: what is wrong, of which field (or
 * address), in which test or run, and about which name. Not where it is in the file.
 * With `renamed`, as the edit leaves it: the problems of a field move with its name. A
 * name that is being WRITTEN is judged for itself, so of a renamed value only what is
 * wrong with its number moves.
 */
function problemKey(p: KnobProblem, renamed?: KnobRename): string {
  let place = placeOf(p);
  let name = p.address === undefined || p.why === "run-key" ? (p.name ?? "") : "";
  if (renamed?.of !== undefined) {
    if (place === renamed.of && name === renamed.from && (p.why === "label-number" || p.why === "label-again")) {
      name = renamed.to;
    }
  } else if (renamed && (place === renamed.from || place.startsWith(`${renamed.from}.`))) {
    place = renamed.to + place.slice(renamed.from.length);
  }
  return [p.why, place, name, p.test ?? "", p.run ?? ""].join(" ");
}

/**
 * The first problem of one field of this file, `index` of its container's list. `whys`:
 * only of these kinds; `labels`: of an enumeration only what is wrong with these values
 * (what an edit of them writes must be good, whatever was wrong with the others).
 */
export function knobProblemAt(
  config: QuvmConfig | null | undefined,
  blocks: Blocks | null | undefined,
  container: string,
  index: number,
  whys?: readonly KnobWhy[],
  labels?: readonly string[]
): KnobProblem | undefined {
  // `knobs.<env|test>[i]`, `agents[a].knobs[i]`
  const [list, depth] = container === "env" || container === "test" ? ["knobs", 2] : ["agents", 3];
  return knobProblems(config, blocks).find(
    (p) =>
      p.container === container && p.at[0] === list && p.at[depth] === index && (!whys || whys.includes(p.why)) &&
      (!labels || p.name === undefined || labels.includes(p.name) || (p.why === "label-again" && labels.includes(p.by ?? "")))
  );
}

/** what is judged only once the declaration itself is good (`knobProblems`) */
const AFTER_FORM: readonly KnobWhy[] = ["default", "description", "value"];

/**
 * The first problem an edit ADDS, or null: what the file had before stays editable, one
 * step at a time. That includes what it had and could not be said: of a field whose
 * type was refused, or that was there twice, no default and no value was judged. `whys`:
 * only of these kinds.
 */
export function newKnobProblem(
  before: QuvmConfig | null | undefined,
  after: QuvmConfig | null | undefined,
  blocks?: Blocks | null,
  renamed?: KnobRename,
  whys?: readonly KnobWhy[]
): KnobProblem | null {
  const now = knobProblems(after, blocks).filter((p) => !whys || whys.includes(p.why));
  if (!now.length) {
    return null;
  }
  const had = new Map<string, number>();
  for (const p of knobProblems(before, blocks)) {
    // (two fields of one name: the one renamed may be either)
    for (const key of new Set([problemKey(p), problemKey(p, renamed)])) {
      had.set(key, (had.get(key) ?? 0) + 1);
    }
  }
  const unjudged = new Set(
    [...knobView(before, blocks).fields.values()]
      .filter((f) => !f.form)
      .map((f) => problemKey({ why: "value", at: [], address: f.address }, renamed))
  );
  return (
    now.find((p) => {
      if (AFTER_FORM.includes(p.why) && unjudged.has(problemKey({ why: "value", at: [], address: placeOf(p) }))) {
        return false;
      }
      const key = problemKey(p);
      const left = had.get(key) ?? 0;
      had.set(key, left - 1);
      return left <= 0;
    }) ?? null
  );
}

/** Why this container can have no new field, whatever it is called: an agent or a block has
 *  a name that the addresses take, a file or a value the name of a class that the fields
 *  bring. Only what the field would add: a bench that has one already is refused for it, and
 *  a second changes nothing. Asked before its name is. */
export function noKnobAt(config: QuvmConfig, container: string, blocks?: Blocks | null): KnobProblem | null {
  const after = withFields(config, container, (list) => [...list, { name: "a_new_field", width: 1, default: 0 } as QuvmKnob]);
  return newKnobProblem(withFields(config, container, (list) => [...list]), after, blocks, undefined, ["word", "file", "port-class"]);
}

/** whether a field that is changed so refuses a value it took before: a bench that
 *  composes this one may give it in its tests, which are in another file */
export function knobNarrowed(before: QuvmKnob | null | undefined, after: QuvmKnob | null | undefined): boolean {
  const was = knobForm(before);
  const now = knobForm(after);
  if (!was || !now) {
    return false;
  }
  return was.kind === "enum" || now.kind === "enum"
    ? !(was.kind === "enum" && now.kind === "enum" && was.labels.every((l) => now.labels.includes(l)))
    : now.low > was.low || now.high < was.high;
}

// ------------------------------------------------- the same in words

/** what a text goes through on its way to the user: `vscode.l10n` in the host */
export interface Texts {
  t(message: string, ...args: (string | number | boolean)[]): string;
}
export const ENGLISH: Texts = {
  t: (message, ...args) => message.replace(/\{(\d+)\}/g, (_, i: string) => String(args[Number(i)])),
};

/** why the lists do not offer to add: the installed quick-uvm is older, or not known */
export const KNOBS_NEED = "needs quick-uvm 1.14";

/** what the version has against a file with the key (`declaresKnobs` is false) */
export function knobsNeedWhy(version: string | null, l10n: Texts = ENGLISH): string {
  return version
    ? l10n.t("`knobs:`, the declared configuration fields, needs quick-uvm 1.14, and {0} is installed: it refuses the file. Install a newer quick-uvm, or remove the fields and their values.", version)
    : l10n.t("`knobs:`, the declared configuration fields, needs quick-uvm 1.14, and it is not known which one is installed. An older one refuses the file.");
}

const fileOwner = (by: string, l10n: Texts): string =>
  by === "test"
    ? l10n.t("a test")
    : by === "virtual sequence"
      ? l10n.t("a virtual sequence")
      : by === "sequence"
        ? l10n.t("a library sequence")
        : by === "sequence item"
          ? l10n.t("the sequence item of an agent")
          : l10n.t("a class of an agent");

/** `knobRange`'s words (the number of a port's value has none) */
export function rangeIn(said: string, l10n: Texts): string {
  const [, low, high] = /^(.*) (?:to|or) ([^ ]+)$/.exec(said) ?? [];
  return low === undefined ? said : / to /.test(said) ? l10n.t("{0} to {1}", low, high) : l10n.t("{0} or {1}", low, high);
}

/** the problem in words: for a refusal, for the finding, and for the reason next to a
 *  control of the panel */
export function knobWhy(p: KnobProblem, l10n: Texts = ENGLISH): string {
  const name = p.name ?? "";
  const by = p.by ?? "";
  const range = rangeIn(p.range ?? "", l10n);
  const container = p.container ?? "";
  const who =
    p.test !== undefined
      ? l10n.t('Test "{0}"', p.test)
      : p.run !== undefined
        ? l10n.t('Run "{0}" of the regression', p.run)
        : p.field
          ? l10n.t('Configuration field "{0}"', `${container}.${p.field}`)
          : l10n.t('A configuration field of "{0}"', container);
  const quotes = p.bool
    ? ` ${l10n.t("(YAML reads on, off, yes and no without quotes as true or false: write such a name in quotes.)")}`
    : "";
  switch (p.why) {
    case "list":
      return l10n.t('"{0}": `knobs:` declares configuration fields, each with a dash before it: `- {name: idle_cycles, width: 8, default: 0}`. A value for one test goes in the `knobs:` of that test.', container);
    case "top":
      return l10n.t("The top-level `knobs:` holds two lists: `env:`, the fields of the environment, and `test:`, those of the tests. The fields of an agent go in the agent.");
    case "entry":
      return p.got
        ? l10n.t('"{0}": an entry of `knobs:` is `{1}`, and not a configuration field: `- {name: idle_cycles, width: 8, default: 0}`.', container, p.got)
        : l10n.t('"{0}": an entry of `knobs:` is empty: a configuration field has a name, a default, and one of width, type and enum.', container);
    case "key":
      return l10n.t("{0}: `{1}` is no key of a configuration field. The keys are name, width, type, enum, default and description.", who, name);
    case "name":
      return name
        ? l10n.t('"{0}" cannot name a configuration field: it is no SystemVerilog name, or a reserved word.', name) + quotes
        : l10n.t("{0} has no name.", who);
    case "one-of":
      return p.got
        ? l10n.t("{0} has {1}: give it exactly one of `width`, `type: int` and `enum`.", who, p.got)
        : l10n.t("{0} has no type: give it exactly one of `width`, `type: int` and `enum`.", who);
    case "width":
      return l10n.t("{0}: the width must be 1 to 64 bits (got {1}).", who, p.got ?? "");
    case "type":
      return l10n.t("{0}: the only `type:` is `int` (got {1}). For an unsigned number give a `width`.", who, p.got ?? "");
    case "enum":
      return l10n.t("{0}: `enum:` must have at least one value, as `name: number`.", who);
    case "label":
      return l10n.t('{0}: "{1}" cannot name a value: it is no SystemVerilog name, or a reserved word.', who, name) + quotes;
    case "label-number":
      return l10n.t('{0}: the number of the value "{1}" must be 0 to {2}.', who, name, String(INT_HIGH));
    case "label-again":
      return l10n.t('{0}: the values "{1}" and "{2}" have the same number, {3}.', who, by, name, p.got ?? "");
    case "default":
      return (
        (p.got === undefined
          ? l10n.t("{0} has no default: give it one, {1}.", who, range)
          : l10n.t("{0}: the default must be {1} (got {2}).", who, range, p.got)) + quotes
      );
    case "description":
      if (p.got !== undefined) {
        return l10n.t("{0}: YAML reads the description ({1}) as something else than a text: write it in quotes.", who, p.got);
      }
      return l10n.t("{0}: the description is written as a comment in the class, and this one reads there like a line that fences your own code (`pragma quickuvm custom …`). Write it with other words.", who);
    case "taken":
      return by
        ? l10n.t('{0}: class `{1}` has the name "{2}" already, as the type of the field "{3}". Choose another name.', who, p.cls ?? "", name, by)
        : l10n.t('{0}: class `{1}` has the name "{2}" already, for something of its own. Choose another name.', who, p.cls ?? "", name);
    case "twice":
      return l10n.t('"{0}" has a configuration field named "{1}" already, and two cannot have one name. Choose another name.', container, name);
    case "uvm":
      return l10n.t('{0}: "{1}" begins with `uvm_`, and such names are UVM\'s. Choose another name.', who, name);
    case "uvm-value":
      return l10n.t('{0}: UVM has a value named "{1}" too, and code that compares with the plain name would read UVM\'s number. Choose another name.', who, name);
    case "label-field":
      return l10n.t('{0}: "{1}" is a value of it and the name of a field of the same class. Rename one of them.', who, name);
    case "label-two":
      return l10n.t('{0}: "{1}" is a value of the field "{2}" too, and both are in one class. Rename one of them.', who, name, by);
    case "port-value":
      return l10n.t('{0}: its value "{1}" is {2}, and "{1}" of port "{3}" of agent "{4}" is {5}. Code that compares with the plain name would read the port\'s number. Give both the same number, or one of them another name.', who, name, p.got ?? "", by, p.cls ?? "", range);
    case "vip":
      return container
        ? l10n.t('The configuration fields of agent "{0}" are declared in its VIP. Here they can only be given values, in the tests.', container)
        : l10n.t("A VIP has no environment and no tests, so the top-level `knobs:` has no place in it: declare the field on the agent.");
    case "word":
      if (by === "instance") {
        return l10n.t('An instance of an agent cannot be named "{0}" here: the class of the environment\'s configuration has the member `{0}_cfg` already, for the configuration fields of the tests. Rename the instance.', name);
      }
      return by === "block"
        ? l10n.t('A block cannot be named "{0}" here: the addresses of the configuration fields of the environment begin with `env`, those of the tests with `test`. Choose another name.', name)
        : l10n.t('An agent cannot be named "{0}" here: the addresses of the configuration fields of the environment begin with `env`, those of the tests with `test`. Choose another name.', name);
    case "file":
      return l10n.t('"{0}" is the name of a class that the configuration fields bring, and also of {1}: both would be one generated file. Choose another name.', name, fileOwner(by, l10n));
    case "port-class":
      return l10n.t('"{0}" is the name of a class that the configuration fields bring, and also a value of port "{1}" of agent "{2}": the bench would declare both in one place. Rename the value.', name, by, p.cls ?? "");
    case "values":
      return l10n.t("{0}: here `knobs:` gives values, as lines `address: value` (`jb.idle_cycles: 3`). The fields are declared on the agent, or in the top-level `knobs:`.", who);
    case "nested":
      return l10n.t("{0}: write the whole address as the key, `{1}.…: value`.", who, p.address ?? "");
    case "no-field":
      if (p.hint === "knob") {
        return p.run !== undefined
          ? l10n.t("{0}: write `knob.{1}`, with `knob.` once.", who, name)
          : l10n.t("{0}: write the address without `knob.`: `{1}`.", who, name);
      }
      if (p.hint === "env") {
        return l10n.t("{0}: `{1}`: the name of a block stands for its environment. Write `{2}`.", who, p.address ?? "", name);
      }
      if (p.hint === "test") {
        return l10n.t('{0}: `{1}`: the tests of block "{2}" do not run in this bench, so their fields are not here.', who, p.address ?? "", name);
      }
      return p.none
        ? l10n.t("{0}: `{1}` is no configuration field: this bench declares none.", who, p.address ?? "")
        : l10n.t("{0}: `{1}` is no configuration field of this bench.", who, p.address ?? "");
    case "value":
      return (
        (p.got === undefined
          ? l10n.t("{0}: `{1}` has no value: it must be {2}.", who, p.address ?? "", range)
          : l10n.t("{0}: `{1}` must be {2} (got {3}).", who, p.address ?? "", range, p.got)) + quotes
      );
    case "run-key":
      return p.address
        ? l10n.t("{0}: `{1}` cannot name a plusarg. For a configuration field write `knob.{2}`.", who, name, p.address)
        : name === "knob"
          ? l10n.t("{0}: the plusarg `knob` has no address: write `knob.<address>`.", who)
          : l10n.t("{0}: `{1}` cannot name a plusarg: a name has letters, digits and underscores.", who, name);
  }
}
