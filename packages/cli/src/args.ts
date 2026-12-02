/**
 * A small, strict argument parser. Unknown options, missing values and
 * repeated options are usage errors; nothing is guessed. Both `--name=value`
 * and `--name value` are accepted. In the second form a value may not start
 * with `-` (apart from `-` itself, which means standard input where a
 * command documents it), so a forgotten value is never filled by the next
 * option; a value that does start with `-` is written `--name=-value`.
 * `--` ends the options, and `-h` is short for `--help`.
 */

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export interface OptionSpec {
  /** True when the option takes a value. */
  value?: boolean;
  /** True when the option may be given more than once. */
  repeat?: boolean;
}

export type OptionSpecs = Readonly<Record<string, OptionSpec>>;

export interface Parsed {
  /** Values of value options, in the order given. */
  values: Map<string, string[]>;
  /** Flags that were given. */
  flags: Set<string>;
  positionals: string[];
}

export function parseArgs(argv: readonly string[], specs: OptionSpecs): Parsed {
  const values = new Map<string, string[]>();
  const flags = new Set<string>();
  const positionals: string[] = [];
  const seen = new Set<string>();

  const record = (name: string): OptionSpec => {
    if (!Object.hasOwn(specs, name)) throw new UsageError(`unknown option --${name}`);
    const spec = specs[name]!;
    if (seen.has(name) && spec.repeat !== true) throw new UsageError(`--${name} was given more than once`);
    seen.add(name);
    return spec;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h') {
      record('help');
      flags.add('help');
      continue;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (name === '') throw new UsageError(`malformed option ${arg}`);
      const spec = record(name);
      if (spec.value === true) {
        let value: string;
        if (eq !== -1) {
          value = arg.slice(eq + 1);
        } else {
          const next = argv[i + 1];
          if (next === undefined || (next.startsWith('-') && next !== '-')) {
            throw new UsageError(`--${name} needs a value (to give a value that starts with "-", write --${name}=VALUE)`);
          }
          value = next;
          i++;
        }
        if (value === '') throw new UsageError(`--${name} needs a value`);
        const list = values.get(name) ?? [];
        list.push(value);
        values.set(name, list);
      } else {
        if (eq !== -1) throw new UsageError(`--${name} does not take a value`);
        flags.add(name);
      }
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') throw new UsageError(`unknown option ${arg}`);
    positionals.push(arg);
  }
  return { values, flags, positionals };
}

/** The single value of an option, or undefined. */
export function one(parsed: Parsed, name: string): string | undefined {
  return parsed.values.get(name)?.[0];
}

/** Every value of a repeatable option. */
export function all(parsed: Parsed, name: string): string[] {
  return parsed.values.get(name) ?? [];
}

/** Throws a usage error when there are fewer positional arguments than `names`, or more unless `variadic`. */
export function expectPositionals(parsed: Parsed, names: readonly string[], variadic = false): void {
  const n = parsed.positionals.length;
  if (n < names.length) throw new UsageError(`missing ${names.slice(n).map((s) => `<${s}>`).join(' ')}`);
  if (!variadic && n > names.length) throw new UsageError(`unexpected argument ${JSON.stringify(parsed.positionals[names.length])}`);
}

/** The most languages `--language` takes. */
const MAX_LANGUAGES = 8;

/**
 * `--language <tag>[,<tag>...]`: the languages of the person in front of
 * the command, in order of preference, each a BCP 47 tag in its canonical
 * form. Undefined when the flag is not given. The one reading of the flag
 * for every command that takes it.
 */
export function languagesOf(parsed: Parsed): string[] | undefined {
  const value = one(parsed, 'language');
  if (value === undefined) return undefined;
  const tags = value.split(',').map((t) => t.trim());
  const canonical = (t: string): boolean => {
    try {
      return t.length <= 35 && /^[A-Za-z0-9-]+$/.test(t) && Intl.getCanonicalLocales(t)[0] === t;
    } catch {
      return false;
    }
  };
  if (tags.length === 0 || tags.length > MAX_LANGUAGES || !tags.every(canonical)) {
    throw new UsageError(`--language takes 1 to ${MAX_LANGUAGES} language tags in their canonical form, separated by commas, such as ar or ar-EG,en`);
  }
  return [...new Set(tags)];
}
