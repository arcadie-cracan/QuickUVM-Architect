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
  isScalar,
  isSeq,
  Scalar,
  visit,
  type Document,
  type ParseOptions,
  type DocumentOptions,
  type SchemaOptions,
  type ScalarTag,
  type Tags,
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
    // (a whole one of 64 bits is a number too, and a bigger one is refused as it is written)
    const x = Number(source.replace(/_/g, ""));
    return !Number.isInteger(x) || Number.isSafeInteger(x) ? x : Math.abs(x) < 2 ** 63 ? String(BigInt(x)) : source;
  }
  return source;
}

/** what an unquoted `on:` is called where a key has to be a name: not a name */
export const readAsBoolean = (word: string): string => `${word} (a YAML boolean)`;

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
  const plain = (n: unknown): n is Scalar & { source: string } =>
    isScalar(n) && n.type === Scalar.PLAIN && !n.tag && typeof n.source === "string";
  const real = (n: unknown): unknown => (isAlias(n) ? n.resolve(doc) : n);
  const seen = new Set<unknown>(); // (an alias may stand inside what it names)
  const values = (n: unknown): void => {
    const node = real(n);
    if (seen.has(node)) {
      return;
    }
    seen.add(node);
    if (plain(node)) {
      set(node, plainValue(node.source));
    } else if (isMap(node) || isSeq(node)) {
      visit(node, {
        Alias: (_, a) => {
          values(a);
        },
        Scalar: (key, s) => {
          if (key === "key") {
            if (plain(s) && BOOL_11.test(s.source)) {
              set(s, readAsBoolean(s.source));
            }
          } else if (plain(s)) {
            set(s, plainValue(s.source));
          }
        },
      });
    }
  };
  const at = (n: unknown, key: string): unknown => {
    const node = real(n);
    return isMap(node) ? node.get(key, true) : undefined;
  };
  const each = (n: unknown, run: (item: unknown) => void): void => {
    const node = real(n);
    if (isSeq(node)) {
      node.items.forEach(run);
    }
  };
  try {
    const root = doc.contents;
    values(at(root, "knobs"));
    each(at(root, "agents"), (a) => values(at(a, "knobs")));
    const agents = real(at(root, "agents"));
    if (isMap(agents)) { // a VIP's manifest: its agents by name
      agents.items.forEach((p) => values(at(at(p.value, "config"), "knobs")));
    }
    each(at(root, "tests"), (t) => values(at(t, "knobs")));
    each(at(at(root, "regress"), "runs"), (r) => values(at(r, "plusargs")));
    return doc.toJS();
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
