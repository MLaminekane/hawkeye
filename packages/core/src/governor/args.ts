/** Reads a command line the way the tool itself would, as far as the governor needs. */

export interface ParsedArgs {
  positionals: string[];
  /** Long or short name without dashes. The last value wins, as in most tools. */
  flags: Map<string, string | true>;
  /** Every value of a repeated flag. */
  all: Map<string, string[]>;
  /** What follows `--`. */
  rest: string[];
  /** A flag we do not know appeared before the verb: its value may look like the verb. */
  doubtful: string | null;
  /** Flags we do not know, and how many words came before each. */
  unknown: { flag: string; at: number }[];
}

export interface FlagSpec {
  /** Flags followed by a value. */
  values: string[];
  /** Flags without a value. Anything else is unknown. */
  switches: string[];
  /** How many words name the action, for `doubtful`. */
  verbs?: number;
  /** Tools of the Go `flag` package, such as terraform, write `-name=value` with one dash. */
  singleDash?: boolean;
  /** `--unknown word`: take the word as its value. For tools with thousands of options. */
  guess?: boolean;
}

export function parseArgs(args: string[], spec: FlagSpec): ParsedArgs {
  const values = new Set(spec.values);
  const switches = new Set(spec.switches);
  const out: ParsedArgs = {
    positionals: [],
    flags: new Map(),
    all: new Map(),
    rest: [],
    doubtful: null,
    unknown: [],
  };
  const verbs = spec.verbs ?? 1;
  const strange = (arg: string): void => {
    out.unknown.push({ flag: arg, at: out.positionals.length });
    if (out.positionals.length < verbs) out.doubtful ??= arg;
  };
  const set = (name: string, value: string | true): void => {
    out.flags.set(name, value);
    if (typeof value === 'string') out.all.set(name, [...(out.all.get(name) ?? []), value]);
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') {
      out.rest = args.slice(i + 1);
      break;
    }
    if (arg === '-' || !arg.startsWith('-')) {
      out.positionals.push(arg);
      continue;
    }
    const long = arg.startsWith('--') || spec.singleDash;
    const body = arg.replace(/^--?/, '');
    const equal = body.indexOf('=');
    if (long || equal > 1 || values.has(body) || switches.has(body)) {
      const name = equal === -1 ? body : body.slice(0, equal);
      if (equal !== -1) set(name, body.slice(equal + 1));
      else if (values.has(name)) set(name, args[++i] ?? '');
      else if (switches.has(name)) set(name, true);
      else {
        strange(arg);
        const next = args[i + 1];
        if (spec.guess && out.positionals.length >= verbs && next && !next.startsWith('-'))
          set(name, args[++i]!);
        else set(name, true);
      }
      continue;
    }
    // Short flags: `-n prod`, `-nprod`, `-it`.
    const first = body[0]!;
    if (values.has(first)) set(first, body.slice(1).replace(/^=/, '') || (args[++i] ?? ''));
    else
      for (const [index, letter] of [...body].entries()) {
        if (values.has(letter)) {
          set(letter, body.slice(index + 1).replace(/^=/, '') || (args[++i] ?? ''));
          break;
        }
        set(letter, true);
        if (!switches.has(letter)) strange(arg);
      }
  }
  return out;
}

export function flag(parsed: ParsedArgs, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = parsed.flags.get(name);
    if (typeof value === 'string') return value;
  }
  return undefined;
}

/** `--force`, `--force=true`, but not `--force=false`. */
export function isOn(parsed: ParsedArgs, ...names: string[]): boolean {
  return names.some((name) => {
    const value = parsed.flags.get(name);
    return value !== undefined && value !== 'false' && value !== '0';
  });
}

/** `*` matches anything, `?` one character. Case does not matter. */
export function globMatch(value: string, pattern: string): boolean {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${source}$`, 'is').test(value);
}
