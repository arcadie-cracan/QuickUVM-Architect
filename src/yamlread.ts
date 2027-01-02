// The numbers and the plain words of a configuration, as quick-uvm reads them.
//
// quick-uvm loads the file with a YAML 1.1 parser and this extension with a YAML 1.2
// one. Where a value is only looked at for what it turns on, `yes` / `no`
// (src/sequences.ts) are enough; the values of `knobs:` are compared, shown and
// written back, so they are read the generator's way: `on` is a boolean, `010` is 8,
// `1_000` is 1000, `1e3` is a text. And a number of 64 bits is kept exact, which a
// JavaScript number does not hold.

import {
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  Scalar,
  visit,
  type Alias,
  type Document,
  type ParseOptions,
  type DocumentOptions,
  type SchemaOptions,
  type ScalarTag,
  type Tags,
  type YAMLMap,
} from "yaml";

const INT_11 =
  /^(?:[-+]?0b[01_]+|[-+]?0[0-7_]+|[-+]?(?:0|[1-9][0-9_]*)|[-+]?0x[0-9a-fA-F_]+)$/;
const FLOAT_11 = /^(?:[-+]?[0-9][0-9_]*\.[0-9_]*(?:[eE][-+][0-9]+)?|\.[0-9][0-9_]*(?:[eE][-+][0-9]+)?)$/;
const BOOL_11 = /^(?:yes|Yes|YES|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF)$/;

/** a whole number exactly, as a number where JavaScript holds it, else as its digits
 *  (quick-uvm takes a text of digits for the number) */
export function exactNumber(n: bigint): number | string {
  return n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : String(n);
}

/** the value of a PLAIN scalar written `source`, as quick-uvm's loader reads it */
export function plainValue(source: string): string | number | boolean | null {
  if (source === "" || /^(?:~|null|Null|NULL)$/.test(source)) {
    return null;
  }
  if (BOOL_11.test(source)) {
    return /^(?:yes|true|on)$/i.test(source);
  }
  if (INT_11.test(source)) {
    const m = /^([-+]?)(0b|0x)?(.*)$/.exec(source.replace(/_/g, "")) as RegExpExecArray;
    const digits = m[2] ? m[2] + m[3] : /^0[0-7]/.test(m[3]) ? `0o${m[3].slice(1)}` : m[3];
    if (!m[3]) {
      return source; // `0x_`: no number, and quick-uvm refuses the file
    }
    const n = BigInt(digits);
    return exactNumber(m[1] === "-" ? -n : n);
  }
  if (FLOAT_11.test(source)) {
    return plainFloat(Number(source.replace(/_/g, "")), source);
  }
  return source;
}

/** (a whole one of 64 bits is a number too, and a bigger one is refused as it is written) */
const plainFloat = (x: number, source: string): string | number =>
  !Number.isInteger(x) || Number.isSafeInteger(x) ? x : Math.abs(x) < 2 ** 63 ? String(BigInt(x)) : source;

/** a date or a time, which quick-uvm's loader makes one of */
const DATE_11 = /^\d{4}-(?:\d\d-\d\d|\d\d?-\d\d?(?:[Tt]|[ \t]+)\d\d?:\d\d:\d\d(?:\.\d*)?(?:[ \t]*(?:Z|[-+]\d\d?(?::\d\d)?))?)$/;

/** ... of one with a tag of YAML's own before it (`!!bool yes`, `!!int 010`), quoted or
 *  not; what such a tag cannot be is a text here, and no YAML to quick-uvm. Undefined:
 *  another tag */
function taggedValue(tag: string, source: string): string | number | boolean | null | undefined {
  const digits = source.replace(/_/g, "");
  switch (tag.replace(/^tag:yaml\.org,2002:/, "")) {
    case "null":
      return null;
    case "bool":
      return /^(?:yes|no|true|false|on|off)$/i.test(source) ? /^(?:yes|true|on)$/i.test(source) : source;
    case "int":
      return INT_11.test(source) ? plainValue(source) : source;
    case "float":
      return /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(digits) ? plainFloat(Number(digits), source) : source;
    default:
      return undefined;
  }
}

/** the value of a scalar of the document as quick-uvm's loader reads it */
export function scalarValue(s: Scalar): unknown {
  const { source, type, tag } = s;
  const read = typeof source !== "string" ? undefined : tag ? taggedValue(tag, source) : type === Scalar.PLAIN ? plainValue(source) : undefined;
  // (a text is the node's own: a mutation may have changed it)
  return read === undefined || (typeof read === "string" && typeof s.value === "string") ? s.value : read;
}

/** what an unquoted `on:` is called where a name has to be: not a name */
export const readAsBoolean = (word: string): string => `${word} (a YAML boolean)`;

/** A scalar that stands where a name belongs (a field, a value of an enumeration, an
 *  address): a word quick-uvm reads as a boolean is called so, and a number is what the
 *  file has, neither being a name. */
export function nameOf(s: Scalar): unknown {
  const value = scalarValue(s);
  return typeof value === "boolean" ? readAsBoolean(s.source ?? "") : typeof value === "number" ? (s.source ?? value) : value;
}

/** (in quotes it is a key like another) */
export const isMergeKey = (key: unknown): boolean =>
  isScalar(key) && key.value === "<<" && (!key.type || key.type === Scalar.PLAIN);

/** is there a merge key (`<<: *base`)? quick-uvm's loader resolves it and this one does
 *  not, so what the file says is not all here. Read from the nodes: a document with a
 *  syntax error cannot be printed */
export function usesMergeKey(doc: Document): boolean {
  let found = false;
  visit(doc, {
    Pair(_, pair) {
      found ||= isMergeKey(pair.key);
      return found ? visit.BREAK : undefined;
    },
  });
  return found;
}

/** The mappings that `map` takes keys from through `<<`, those that they take from
 *  included. A key comes from the first one that has it, where `map` has none. */
export function mergedInto(doc: Document, map: YAMLMap): YAMLMap[] {
  const out: YAMLMap[] = [];
  const real = (n: unknown): unknown => (isAlias(n) ? n.resolve(doc) : n);
  const from = (m: YAMLMap): void => {
    for (const pair of m.items.filter((p) => isMergeKey(p.key))) {
      const value = real(pair.value);
      for (const source of (isSeq(value) ? value.items : [value]).map(real)) {
        if (isMap(source) && source !== map && !out.includes(source)) {
          out.push(source);
          from(source);
        }
      }
    }
  };
  from(map);
  return out;
}

/** how many uses of an anchor are read (the library's own 100 is less than a long list of
 *  tests with one `knobs: *common`). Nested ones multiply, so what grows without end is
 *  still refused, at once. */
const ALIASES = { maxAliasCount: 10000 };

/** The document with what each merge key brings written in its place, and what each alias
 *  names in the alias's: the configuration that quick-uvm gets. (A merge key may hold the
 *  anchor of an alias elsewhere, or bring it after that alias: gone with the key, or too
 *  late, the alias named nothing, the file could not be read and nothing was refused.) To
 *  be read only: the same nodes stand in several places. A file with an alias that names
 *  nothing is left as it is. */
export function foldMerges(doc: Document): Document {
  let few = true;
  try {
    doc.toJS(ALIASES);
  } catch (e) {
    if (/Unresolved alias/.test(String((e as Error)?.message))) {
      return doc;
    }
    // more aliases than the library reads, its guard against ones that multiply without
    // end: they stay, without the merge keys' own (which may be what was too many)
    few = false;
  }
  const name = (key: unknown): string => {
    const node = isAlias(key) ? key.resolve(doc) : key;
    return String(isScalar(node) ? node.value : node);
  };
  const folded: [YAMLMap, YAMLMap["items"]][] = [];
  const named: (() => void)[] = [];
  visit(doc, {
    Alias(key, alias: Alias, path) {
      const node = alias.resolve(doc);
      const parent = path[path.length - 1];
      if (!node || path.includes(node as never)) {
        return; // (an alias inside what it names has no end)
      }
      named.push(() => {
        if (isPair(parent)) {
          parent[key as "key" | "value"] = node;
        } else if (isSeq(parent)) {
          parent.items[key as number] = node;
        }
      });
    },
    Map(_, map) {
      const own = map.items.filter((p) => !isMergeKey(p.key));
      if (own.length < map.items.length) {
        const has = new Set(own.map((p) => name(p.key)));
        for (const pair of mergedInto(doc, map).flatMap((m) => m.items)) {
          if (!isMergeKey(pair.key) && !has.has(name(pair.key))) {
            has.add(name(pair.key));
            own.push(pair);
          }
        }
        folded.push([map, own]);
      }
    },
  });
  folded.forEach(([map, items]) => (map.items = items));
  if (few) {
    named.forEach((put) => put());
  }
  return doc;
}

/**
 * `doc.toJS()`, with everything that has to do with `knobs:` — the declarations, the
 * values of the tests, the plusargs of the regression's runs — read the way quick-uvm
 * reads it. The rest of the configuration is as `toJS` gives it. May throw where
 * `toJS` does (an alias with no anchor).
 */
export function asRead(doc: Document): unknown {
  const was: [Scalar, unknown][] = [];
  const set = (s: Scalar, value: unknown): void => {
    if (!Object.is(s.value, value)) {
      was.push([s, s.value]);
      s.value = value;
    }
  };
  const real = (n: unknown): unknown => (isAlias(n) ? n.resolve(doc) : n);
  const seen = new Set<unknown>(); // (an alias may stand inside what it names)
  const values = (n: unknown): void => {
    const node = real(n);
    if (seen.has(node)) {
      return;
    }
    seen.add(node);
    if (isScalar(node)) {
      set(node, scalarValue(node));
    } else if (isMap(node) || isSeq(node)) {
      visit(node, {
        Alias: (_, a) => {
          values(a);
        },
        Scalar: (key, s) => {
          set(s, key === "key" ? nameOf(s) : scalarValue(s));
        },
      });
    }
  };
  const at = (n: unknown, key: string): unknown => {
    const node = real(n);
    return isMap(node) ? node.get(key, true) : undefined;
  };
  /** ... and the ones a merge key brings under that name: what reads them (`flat`,
   *  src/knobs.ts) has no document to ask */
  const all = (n: unknown, key: string): unknown[] => {
    const node = real(n);
    return isMap(node) ? [node, ...mergedInto(doc, node)].map((m) => at(m, key)) : [];
  };
  const each = (n: unknown, run: (item: unknown) => void): void => {
    const node = real(n);
    if (isSeq(node)) {
      node.items.forEach(run);
    }
  };
  const fields = (list: unknown): void => {
    values(list);
    each(list, (field) => {
      const name = real(at(field, "name"));
      const said = real(at(field, "description"));
      if (isScalar(name) && name.value !== null) {
        set(name, nameOf(name));
      }
      // (a description that looks like a text here and is none to quick-uvm: a long
      // number, which `values` keeps as its digits, and a date, which stays as it is written)
      if (isScalar(said) && typeof said.value === "string" && said.type === Scalar.PLAIN && !said.tag && said.source) {
        const { source } = said;
        set(said, INT_11.test(source) || FLOAT_11.test(source) ? Number(source) : DATE_11.test(source) ? { source } : said.value);
      }
    });
  };
  try {
    const root = doc.contents;
    values(at(root, "knobs"));
    for (const list of ["env", "test"]) {
      fields(at(at(root, "knobs"), list));
    }
    each(at(root, "agents"), (a) => all(a, "knobs").forEach(fields));
    const agents = real(at(root, "agents"));
    if (isMap(agents)) { // a VIP's manifest: its agents by name
      agents.items.forEach((p) => fields(at(at(p.value, "config"), "knobs")));
    }
    each(at(root, "tests"), (t) => all(t, "knobs").forEach(values));
    each(at(at(root, "regress"), "runs"), (r) => all(r, "plusargs").forEach(values));
    return doc.toJS(ALIASES);
  } finally {
    for (const [s, value] of was.reverse()) {
      s.value = value;
    }
  }
}

/**
 * How a document that will be WRITTEN is parsed: a whole number nobody changed is
 * printed as it was. The library prints the value, so `0x00FF` became `0xff`, `010`
 * (8 to quick-uvm) `10`, and 18446744073709551615 another number, in a gesture that
 * had nothing to do with it.
 */
export const KEEP_NUMBERS: ParseOptions & DocumentOptions & SchemaOptions = {
  customTags: (tags: Tags): Tags =>
    tags.map((t) => {
      if (typeof t !== "object" || t.tag !== "tag:yaml.org,2002:int") {
        return t;
      }
      const int = t as ScalarTag;
      return {
        ...int,
        stringify: (item, ctx, onComment, onChompKeep) =>
          item.source && /^[-+]?[0-9]/.test(item.source) && Number(item.source) === item.value
            ? item.source
            : (int.stringify?.(item, ctx, onComment, onChompKeep) ?? String(item.value)),
      } satisfies ScalarTag;
    }),
};
