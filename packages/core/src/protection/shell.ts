/**
 * Shell reader: turns a command line into the commands it would run.
 *
 * It is not a full POSIX parser. It covers what matters to judge a command:
 * quoting, lists, pipelines, substitutions, redirections, heredocs, simple
 * variables, `cd`, wrappers such as `sudo`, and strings handed to another shell.
 * What it cannot resolve is marked `dynamic` instead of being guessed.
 */

export interface Word {
  text: string;
  /** Part of the value is only known at run time. */
  dynamic: boolean;
  /** Contains an unquoted `*`, `?` or `[`. */
  glob: boolean;
  /** Names of the variables used, resolved or not. */
  vars: string[];
  /** Commands run by `$(…)`, backticks or `<(…)` inside the word. */
  subs: ShellCommand[];
  /** Comes from an argument of the function that is being read: `$1`, `"$@"`. */
  argument?: boolean;
}

export interface Redirect {
  op: string;
  target: Word;
}

export interface ShellCommand {
  /** Program name without its directory, wrappers removed. */
  name: string;
  /** Arguments after the program name. */
  args: Word[];
  /** Program as written, directory included. */
  program: string;
  assigns: Record<string, string>;
  redirects: Redirect[];
  /** Heredoc or here-string body. */
  stdin?: string;
  /** Working directory, or null when it cannot be known. */
  cwd: string | null;
  /** Commands on the left of this one in the same pipeline. */
  pipedFrom: ShellCommand[];
  elevated: boolean;
  /** Arguments also come from a pipe (`xargs`) or a search (`find -exec`). */
  openArgs: boolean;
  /** Function whose body contains this command. */
  inFunction?: string;
  background: boolean;
}

export interface ShellContext {
  cwd: string;
  home: string;
  env?: Record<string, string | undefined>;
}

const MAX_DEPTH = 8;
const MAX_COMMANDS = 500;
const MAX_LENGTH = 200_000;

const RESERVED = new Set([
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'do',
  'done',
  'while',
  'until',
  'case',
  'esac',
  '{',
  '}',
  '!',
  'time',
  'function',
]);
export const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ash']);

interface State {
  vars: Map<string, string | null>;
  cwd: string | null;
  /** Arguments of the function, when it is read for one of its calls. Null when unknown. */
  args?: Word[] | null;
  /** Functions being called now: a function that calls itself is read once. */
  calls?: string[];
}

/** What every reader of one command line knows. */
interface Shared {
  /** Every body given to a name: a second definition may never run. */
  functions: Map<string, string[]>;
  read: Set<string>;
  temporary: number;
}
/** Calls read with their own arguments. Past that, a call counts as unknown. */
const MAX_CALLS = 60;

class TooComplex extends Error {}

function joinPath(cwd: string | null, path: string): string | null {
  if (path.startsWith('/')) return normalizePath(path);
  return cwd === null ? null : normalizePath(`${cwd}/${path}`);
}

export function normalizePath(path: string): string {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `/${out.join('/')}`;
}

function emptyWord(): Word {
  return { text: '', dynamic: false, glob: false, vars: [], subs: [] };
}

class Reader {
  private pos = 0;
  private readonly heredocs: { command: ShellCommand; tag: string; raw: boolean; tabs: boolean }[] =
    [];

  constructor(
    private readonly src: string,
    private readonly ctx: ShellContext,
    private readonly state: State,
    private readonly out: ShellCommand[],
    private readonly depth: number,
    private readonly inFunction?: string,
    private readonly shared: Shared = { functions: new Map(), read: new Set(), temporary: 0 },
  ) {
    if (depth > MAX_DEPTH) throw new TooComplex('nesting too deep');
  }

  private peek(offset = 0): string {
    return this.src[this.pos + offset] ?? '';
  }

  /** Reads commands until `end` (a closing parenthesis or backtick) or the end of the text. */
  readList(end = ''): ShellCommand[] {
    const found: ShellCommand[] = [];
    let pipeline: ShellCommand[] = [];

    const commit = (command: ShellCommand | null): void => {
      if (!command) return;
      command.pipedFrom = [...pipeline];
      pipeline.push(unwrap(command));
      for (const c of this.expand(command)) {
        found.push(c);
        this.out.push(c);
      }
      if (this.out.length > MAX_COMMANDS) throw new TooComplex('too many commands');
    };

    while (this.pos < this.src.length) {
      this.skipBlanks();
      const c = this.peek();
      if (c === '') break;
      if (end && c === end) {
        this.pos++;
        return found;
      }
      if (c === '\n') {
        this.pos++;
        this.readHeredocs();
        pipeline = [];
      } else if (c === ';' || c === ')') {
        this.pos++;
        pipeline = [];
      } else if (c === '&') {
        const isAnd = this.peek(1) === '&';
        this.pos += isAnd ? 2 : 1;
        const last = pipeline.at(-1);
        if (last && !isAnd) last.background = true;
        pipeline = [];
      } else if (c === '|') {
        if (this.peek(1) === '|') {
          this.pos += 2;
          pipeline = [];
        } else {
          this.pos += this.peek(1) === '&' ? 2 : 1;
        }
      } else if (c === '(') {
        this.pos++;
        const before = this.state.cwd;
        const inner = new Reader(
          this.src.slice(this.pos),
          this.ctx,
          { ...this.state, vars: new Map(this.state.vars), cwd: before },
          this.out,
          this.depth + 1,
          this.inFunction,
          this.shared,
        );
        const commands = inner.readList(')');
        this.pos += inner.pos;
        for (const command of commands) command.pipedFrom.unshift(...pipeline);
        found.push(...commands);
        pipeline.push(...commands);
      } else {
        commit(this.readCommand(end));
      }
    }
    this.readHeredocs();
    return found;
  }

  private skipBlanks(): void {
    for (;;) {
      const c = this.peek();
      if (c === ' ' || c === '\t' || c === '\r') this.pos++;
      else if (c === '\\' && this.peek(1) === '\n') this.pos += 2;
      else if (c === '#') {
        while (this.pos < this.src.length && this.peek() !== '\n') this.pos++;
      } else return;
    }
  }

  private readCommand(end: string): ShellCommand | null {
    const words: Word[] = [];
    let declares = false;
    const command: ShellCommand = {
      name: '',
      args: [],
      program: '',
      assigns: {},
      redirects: [],
      cwd: this.state.cwd,
      pipedFrom: [],
      elevated: false,
      openArgs: false,
      inFunction: this.inFunction,
      background: false,
    };

    for (;;) {
      const start = this.pos;
      this.skipBlanks();
      const c = this.peek();
      if (c === '' || c === '\n' || c === ';' || c === '|' || c === ')') break;
      if (end && c === end) break;
      if (c === '&' && this.peek(1) !== '>') break;
      if (c === '(') {
        if (words.length === 1 && this.src.slice(this.pos).match(/^\(\s*\)/)) {
          this.readFunction(words[0]!.text);
          return null;
        }
        if (words.length > 0 && start === this.pos) this.pos++;
        break;
      }
      if (declares && words.length === 1 && c === '{') {
        this.readFunction(words[0]!.text);
        return null;
      }
      if (this.readRedirect(command)) continue;

      for (const word of this.readWord(end)) {
        const assign = /^([A-Za-z_]\w*)=/.exec(word.text);
        if (words.length === 0 && assign) {
          const value = word.text.slice(assign[0].length);
          command.assigns[assign[1]!] = value;
          this.state.vars.set(assign[1]!, word.dynamic ? null : value);
          command.args.push(...word.subs.map(() => word));
        } else if (words.length === 0 && !word.dynamic && RESERVED.has(word.text)) {
          declares = word.text === 'function';
          continue;
        } else {
          words.push(word);
        }
      }
      if (this.pos === start) this.pos++;
    }

    const [first, ...rest] = words;
    if (!first) {
      if (command.redirects.length === 0 && Object.keys(command.assigns).length === 0) return null;
      return command;
    }
    command.program = first.text;
    command.name = first.text.split('/').pop() ?? first.text;
    command.args = rest;
    if (first.subs.length > 0 || (first.dynamic && first.text === '')) {
      command.args.unshift(first);
      // `t() { "$@"; }` says nothing by itself: each call is read with its own arguments. During a
      // call, arguments that were lost (`shift` in a loop) are unknown code.
      const definition = this.inFunction && !this.state.calls?.length;
      command.name = first.argument && definition ? '$argument' : '$dynamic';
    }
    if (command.name === 'shift' || command.name === 'set') this.changeArguments(command);
    if (command.name === 'cd' || command.name === 'pushd') this.changeDirectory(rest);
    if (command.name === 'export' || command.name === 'local' || command.name === 'declare') {
      for (const word of rest) {
        const match = /^([A-Za-z_]\w*)=(.*)$/s.exec(word.text);
        if (match) this.state.vars.set(match[1]!, word.dynamic ? null : match[2]!);
      }
    }
    if (command.name === 'for' || command.name === 'read') {
      for (const word of rest.slice(0, 1)) this.state.vars.set(word.text, null);
    }
    return command;
  }

  private changeArguments({ name, args }: ShellCommand): void {
    const known = this.state.args;
    if (!known) return;
    const plain = args.every((a) => !a.dynamic);
    // In a loop or a condition, nobody knows how many times it runs.
    if (!plain || /\b(?:while|until|for|if|case)\b|&&|\|\|/.test(this.src)) this.state.args = null;
    else if (name === 'shift') this.state.args = known.slice(Number(args[0]?.text ?? 1));
    else if (args[0]?.text === '--') this.state.args = args.slice(1);
    else if (args.some((a) => !/^[-+]/.test(a.text))) this.state.args = null;
  }

  private changeDirectory(args: Word[]): void {
    const target = args.find((a) => !a.text.startsWith('-') || a.text === '-');
    if (!target) this.state.cwd = this.ctx.home;
    else if (target.dynamic || target.text === '-') this.state.cwd = null;
    else this.state.cwd = joinPath(this.state.cwd, target.text);
  }

  private readFunction(name: string): void {
    this.pos += this.src.slice(this.pos).match(/^(?:\(\s*\)\s*)?/)![0].length;
    if (this.peek() !== '{' && this.peek() !== '(') return;
    const close = this.peek() === '{' ? '}' : ')';
    this.pos++;
    const inner = new Reader(
      this.src.slice(this.pos),
      this.ctx,
      { vars: new Map(this.state.vars), cwd: this.state.cwd, calls: this.state.calls },
      this.out,
      this.depth + 1,
      name,
      this.shared,
    );
    inner.readList(close);
    const body = this.src.slice(this.pos, this.pos + inner.pos).replace(/[})]$/, '');
    this.shared.functions.set(name, [...(this.shared.functions.get(name) ?? []), body]);
    this.pos += inner.pos;
  }

  private readRedirect(command: ShellCommand): boolean {
    const match = /^(?:\d+|&)?(<<<|<<-?|>>|>\||>&|<&|<>|>|<)/.exec(this.src.slice(this.pos));
    if (!match) return false;
    const op = match[1]!;
    // `<(…)` and `>(…)` are words, not redirections.
    if ((op === '<' || op === '>') && this.src[this.pos + match[0].length] === '(') return false;
    this.pos += match[0].length;
    this.skipBlanks();

    if (op === '<<' || op === '<<-') {
      const tag = /^(?:'([^']*)'|"([^"]*)"|(\\?[^\s;|&<>()]+))/.exec(this.src.slice(this.pos));
      if (!tag) return true;
      this.pos += tag[0].length;
      const bare = tag[3]?.replace(/\\/g, '');
      this.heredocs.push({
        command,
        tag: tag[1] ?? tag[2] ?? bare ?? '',
        raw: tag[3] === undefined || tag[3].startsWith('\\'),
        tabs: op === '<<-',
      });
      return true;
    }

    const [target] = this.readWord('');
    if (!target) return true;
    if (op === '<<<') {
      command.stdin = target.text;
      if (target.subs.length > 0) command.redirects.push({ op, target });
    } else if (!(op.endsWith('&') && /^(\d+|-)$/.test(target.text))) {
      command.redirects.push({ op: op.startsWith('>') ? op : '<', target });
    }
    return true;
  }

  private readHeredocs(): void {
    for (const doc of this.heredocs.splice(0)) {
      const lines: string[] = [];
      while (this.pos < this.src.length) {
        const eol = this.src.indexOf('\n', this.pos);
        const line = this.src.slice(this.pos, eol === -1 ? undefined : eol);
        this.pos = eol === -1 ? this.src.length : eol + 1;
        if ((doc.tabs ? line.replace(/^\t+/, '') : line) === doc.tag) break;
        lines.push(line);
      }
      doc.command.stdin = lines.join('\n');
      if (!doc.raw && /\$\(|`/.test(doc.command.stdin)) {
        // An unquoted tag still runs the substitutions of the body.
        const word = emptyWord();
        const body = new Reader(
          doc.command.stdin,
          this.ctx,
          this.state,
          this.out,
          this.depth + 1,
          this.inFunction,
        );
        body.readQuoted(word, '');
        doc.command.redirects.push({ op: '<<', target: word });
      }
    }
  }

  /** Reads one word. Brace expansion can produce several. */
  private readWord(end: string): Word[] {
    const word = emptyWord();
    let braces = false;
    let started = false;

    while (this.pos < this.src.length) {
      const c = this.peek();
      if (/[\s;|&()<>]/.test(c)) {
        if ((c === '<' || c === '>') && this.peek(1) === '(') {
          this.pos += 2;
          word.subs.push(...this.readNested(')'));
          word.dynamic = true;
          started = true;
          continue;
        }
        break;
      }
      if (end && c === end) break;

      if (!started && c && this.state.args) {
        const all = /^(?:"\$(?:@|\{@(?::(\d))?\})"|\$(?:[@*]|\{[@*]\}))(?=[\s;|&()<>]|$)/.exec(
          this.src.slice(this.pos),
        );
        if (all) {
          this.pos += all[0].length;
          return this.state.args.slice(Math.max(Number(all[1] ?? 1) - 1, 0));
        }
      }

      if (c === "'") {
        const close = this.src.indexOf("'", this.pos + 1);
        const stop = close === -1 ? this.src.length : close;
        word.text += this.src.slice(this.pos + 1, stop);
        this.pos = stop + 1;
      } else if (c === '"') {
        this.pos++;
        this.readQuoted(word, '"');
      } else if (c === '\\') {
        word.text += this.peek(1) === '\n' ? '' : this.peek(1);
        this.pos += 2;
      } else if (c === '$' && this.peek(1) === "'") {
        this.pos += 2;
        this.readAnsi(word);
      } else if (c === '$' || c === '`') {
        this.readExpansion(word);
      } else if (c === '~' && !started) {
        const user = /^~[^/\s;|&()<>]*/.exec(this.src.slice(this.pos))![0];
        word.text += user === '~' ? this.ctx.home : user;
        this.pos += user.length;
      } else {
        if (c === '*' || c === '?' || c === '[') word.glob = true;
        if (c === '{') braces = true;
        word.text += c;
        this.pos++;
      }
      started = true;
    }
    if (!started) return [];
    return braces ? expandBraces(word.text).map((text) => ({ ...word, text })) : [word];
  }

  /** Reads text where `$`, backticks and `\` are active, up to `close` (or the end when empty). */
  readQuoted(word: Word, close: string): void {
    while (this.pos < this.src.length) {
      const c = this.peek();
      if (close && c === close) {
        this.pos++;
        return;
      }
      if (c === '\\' && /[$`"\\\n]/.test(this.peek(1))) {
        word.text += this.peek(1) === '\n' ? '' : this.peek(1);
        this.pos += 2;
      } else if (c === '$' || c === '`') {
        this.readExpansion(word);
      } else {
        word.text += c;
        this.pos++;
      }
    }
  }

  private readAnsi(word: Word): void {
    const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', e: '\x1b', a: '\x07' };
    while (this.pos < this.src.length && this.peek() !== "'") {
      if (this.peek() !== '\\') {
        word.text += this.peek();
        this.pos++;
        continue;
      }
      const rest = this.src.slice(this.pos + 1);
      const code = /^(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|([0-7]{1,3}))/.exec(rest);
      if (code) {
        const hex = code[1] ?? code[2];
        word.text += String.fromCharCode(hex ? parseInt(hex, 16) : parseInt(code[3]!, 8));
        this.pos += 1 + code[0].length;
      } else {
        word.text += simple[rest[0] ?? ''] ?? rest[0] ?? '';
        this.pos += 2;
      }
    }
    this.pos++;
  }

  private readNested(close: string): ShellCommand[] {
    const inner = new Reader(
      this.src.slice(this.pos),
      this.ctx,
      { ...this.state, vars: new Map(this.state.vars) },
      this.out,
      this.depth + 1,
      this.inFunction,
      this.shared,
    );
    const commands = inner.readList(close);
    this.pos += inner.pos;
    return commands;
  }

  private readExpansion(word: Word): void {
    const rest = this.src.slice(this.pos);
    if (rest.startsWith('`')) {
      this.pos++;
      word.subs.push(...this.readNested('`'));
      word.dynamic = true;
      return;
    }
    if (rest.startsWith('$((')) {
      const close = this.src.indexOf('))', this.pos);
      this.pos = close === -1 ? this.src.length : close + 2;
      word.dynamic = true;
      return;
    }
    if (rest.startsWith('$(')) {
      this.pos += 2;
      const commands = this.readNested(')');
      const literal = literalOutput(commands) ?? this.newTemporary(commands);
      if (literal === null) word.dynamic = true;
      else word.text += literal;
      word.subs.push(...commands);
      return;
    }
    const position = /^\$(?:([1-9])|\{([1-9])\})/.exec(rest);
    const given = position && this.state.args;
    if (given) {
      this.pos += position[0].length;
      const value = given[Number(position[1] ?? position[2]) - 1];
      if (!value) return;
      word.text += value.text;
      word.dynamic ||= value.dynamic;
      word.glob ||= value.glob;
      word.vars.push(...value.vars);
      word.subs.push(...value.subs);
      return;
    }
    const match = /^\$(?:\{([A-Za-z_]\w*)([^}]*)\}|([A-Za-z_]\w*)|([0-9@*#?$!-]))/.exec(rest);
    if (!match) {
      if (rest.startsWith('${')) {
        const close = this.src.indexOf('}', this.pos);
        this.pos = close === -1 ? this.src.length : close + 1;
        word.dynamic = true;
        return;
      }
      word.text += '$';
      this.pos++;
      return;
    }
    this.pos += match[0].length;
    const name = match[1] ?? match[3];
    if (!name) {
      word.dynamic = true;
      if (/[1-9@*]/.test(match[4]!)) word.argument = true;
      return;
    }
    word.vars.push(name);
    const value = this.lookup(name);
    if (value === undefined || value === null || match[2]) {
      const fallback = /^:?[-=]([^$`]*)$/.exec(match[2] ?? '');
      if (fallback && (value === undefined || value === null)) {
        word.text += fallback[1]!.replace(/^["']|["']$/g, '');
        return;
      }
      word.dynamic = true;
      word.text += match[0];
      return;
    }
    if (/[*?[]/.test(value)) word.glob = true;
    word.text += value;
  }

  /**
   * `$(mktemp -d)` is a new path in the temporary folder. Its name does not matter, unless something
   * on the same line could have replaced the program.
   */
  private newTemporary(commands: ShellCommand[]): string | null {
    const [only] = commands;
    if (commands.length !== 1 || only?.program !== 'mktemp') return null;
    if (only.args.some((a) => a.dynamic || !/^-[dqt]+$|^[\w.-]*X{3,}$|^[a-z][\w.-]*$/.test(a.text)))
      return null;
    if (only.args.some((a) => /X{3,}$/.test(a.text)) && !only.args.some((a) => /t/.test(a.text)))
      return null;
    if (this.state.vars.has('PATH') || this.state.vars.has('TMPDIR')) return null;
    if (this.shared.functions.has('mktemp')) return null;
    if (this.out.some((c) => /^(?:source|\.|eval|alias|hash|enable)$/.test(c.name))) return null;
    return `${this.lookup('TMPDIR')}/mktemp.${++this.shared.temporary}`;
  }

  private lookup(name: string): string | null | undefined {
    if (this.state.vars.has(name)) return this.state.vars.get(name);
    if (name === 'HOME') return this.ctx.home;
    if (name === 'PWD') return this.state.cwd;
    if (name === 'IFS') return ' ';
    if (name === 'TMPDIR') return (this.ctx.env?.TMPDIR ?? '/tmp').replace(/\/$/, '');
    return undefined;
  }

  // ── Wrappers and nested shells ──

  /** Returns the command and every command it starts. */
  private expand(command: ShellCommand): ShellCommand[] {
    const unwrapped = unwrap(command);
    const all = unwrapped === command ? [command] : [command, unwrapped];
    const script = nestedScript(unwrapped);
    if (script !== null) {
      const commands: ShellCommand[] = [];
      new Reader(
        script,
        this.ctx,
        { vars: new Map(this.state.vars), cwd: unwrapped.cwd, calls: this.state.calls },
        commands,
        this.depth + 1,
        this.inFunction,
        this.shared,
      ).readList();
      for (const c of commands) c.elevated ||= unwrapped.elevated;
      all.push(...commands);
    }
    if (unwrapped.name === 'find') all.push(...findActions(unwrapped));
    for (const c of all.slice()) all.push(...this.called(c));
    return all;
  }

  /** What a function runs for this call. Only those that use their arguments: the rest was read. */
  private called(command: ShellCommand): ShellCommand[] {
    const { program, args } = command;
    const { functions, read } = this.shared;
    const calls = this.state.calls ?? [];
    const bodies = (functions.get(program) ?? []).filter((body) =>
      /\$(?:[1-9@*]|\{[1-9@*])/.test(body),
    );
    if (bodies.length === 0 || calls.includes(program)) return [];
    // `b() { a "$@"; }`: read when `b` is called, with what it receives.
    if (this.inFunction && calls.length === 0 && args.some((a) => a.argument)) return [];
    const call = JSON.stringify([program, command.cwd, args.map((a) => [a.text, a.dynamic])]);
    if (read.has(call)) return [];
    if (read.size >= MAX_CALLS)
      return [{ ...command, name: '$dynamic', program: '', args: [emptyWord()] }];
    read.add(call);
    const commands: ShellCommand[] = [];
    for (const body of bodies)
      new Reader(
        body,
        this.ctx,
        {
          ...{ vars: new Map(this.state.vars), cwd: command.cwd },
          ...{ args, calls: [...calls, program] },
        },
        commands,
        this.depth + 1,
        program,
        this.shared,
      ).readList();
    for (const c of commands) c.elevated ||= command.elevated;
    return commands;
  }
}

/** Output of `$(echo …)`, used to hide a name from pattern checks. */
function literalOutput(commands: ShellCommand[]): string | null {
  const [only] = commands;
  if (commands.length !== 1 || !only || (only.name !== 'echo' && only.name !== 'printf'))
    return null;
  if (only.args.some((a) => a.dynamic)) return null;
  return only.args
    .map((a) => a.text)
    .filter((t) => t !== '-n')
    .join(' ');
}

const MAX_EXPANSIONS = 256;

function expandBraces(text: string): string[] {
  let words = [text];
  for (;;) {
    const next: string[] = [];
    let changed = false;
    for (const word of words) {
      const match = /^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/s.exec(word);
      if (!match) next.push(word);
      else {
        changed = true;
        for (const part of match[2]!.split(',')) next.push(`${match[1]}${part}${match[3]}`);
      }
      if (next.length > MAX_EXPANSIONS) throw new TooComplex('too many expansions');
    }
    if (!changed) return words;
    words = next;
  }
}

/** Options that take a value, per wrapper. */
const WRAPPERS: Record<string, RegExp> = {
  sudo: /^-[ugphCTRD]$|^--(user|group|prompt|host|chdir)$/,
  doas: /^-[uC]$/,
  env: /^-[uSC]$|^--(unset|chdir)$/,
  nohup: /^$/,
  nice: /^-n$/,
  ionice: /^-[cnp]$/,
  timeout: /^-[ks]$|^--(kill-after|signal)$/,
  stdbuf: /^-[ioe]$/,
  xargs: /^-[IiLlnPsdEa]$|^--(max-args|max-procs|replace|delimiter|arg-file)$/,
  command: /^$/,
  builtin: /^$/,
  exec: /^-a$/,
  setsid: /^$/,
  caffeinate: /^-[tw]$/,
  busybox: /^$/,
  watch: /^-n$|^--interval$/,
  strace: /^-[eopsP]$/,
};

function unwrap(command: ShellCommand): ShellCommand {
  let current = command;
  for (let i = 0; i < 10; i++) {
    const valued = WRAPPERS[current.name];
    if (!valued) return current;
    const rest = [...current.args];
    const assigns = { ...current.assigns };
    while (rest.length > 0) {
      const text = rest[0]!.text;
      if (text.startsWith('-') && text !== '-') {
        rest.shift();
        if (text === '--') break;
        if (valued.test(text)) rest.shift();
      } else if (current.name === 'env' && /^\w+=/.test(text)) {
        assigns[text.slice(0, text.indexOf('='))] = text.slice(text.indexOf('=') + 1);
        rest.shift();
      } else break;
    }
    if (current.name === 'timeout') rest.shift();
    const [first, ...args] = rest;
    if (!first) return current;
    current = {
      ...current,
      name: first.text.split('/').pop() ?? first.text,
      program: first.text,
      args,
      assigns,
      elevated: current.elevated || current.name === 'sudo' || current.name === 'doas',
      openArgs: current.openArgs || current.name === 'xargs',
    };
  }
  return current;
}

/** Text that the command hands to a shell, or null. */
function nestedScript(command: ShellCommand): string | null {
  const { name, args } = command;
  if (name === 'eval') return args.map((a) => a.text).join(' ');
  if (SHELLS.has(name) || name === 'su') {
    const flag = args.findIndex((a) => /^-[a-z]*c$/.test(a.text) || a.text === '--command');
    if (flag >= 0) return args[flag + 1]?.text ?? null;
    if (SHELLS.has(name) && args.every((a) => a.text.startsWith('-'))) {
      if (command.stdin !== undefined) return command.stdin;
      const source = command.pipedFrom.at(-1);
      if (source && (source.name === 'echo' || source.name === 'printf')) {
        return source.args
          .filter((a) => !/^-[neE]+$/.test(a.text))
          .map((a) => a.text)
          .join(' ')
          .replace(/\\n/g, '\n');
      }
    }
  }
  if (name === 'ssh') {
    const host = args.findIndex(
      (a, i) =>
        !a.text.startsWith('-') && !/^-[bcDEeFIiJLlmOopQRSWw]$/.test(args[i - 1]?.text ?? ''),
    );
    const remote = args.slice(host + 1).map((a) => a.text);
    return host >= 0 && remote.length > 0 ? remote.join(' ') : null;
  }
  return null;
}

/** Commands run by `find … -exec`. */
function findActions(command: ShellCommand): ShellCommand[] {
  const found: ShellCommand[] = [];
  const { args } = command;
  const firstTest = args.findIndex((a) => /^[-(!]/.test(a.text));
  const roots = firstTest === -1 ? args : args.slice(0, firstTest);
  for (let i = 0; i < args.length; i++) {
    if (!/^-(exec|execdir|ok|okdir)$/.test(args[i]!.text)) continue;
    const stop = args.findIndex((a, j) => j > i && (a.text === ';' || a.text === '+'));
    const [first, ...rest] = args.slice(i + 1, stop === -1 ? undefined : stop);
    if (!first) continue;
    found.push(
      unwrap({
        ...command,
        name: first.text.split('/').pop() ?? first.text,
        program: first.text,
        args: rest.flatMap((a) => (a.text === '{}' ? roots : [a])),
        openArgs: true,
      }),
    );
  }
  return found;
}

export interface ParsedShell {
  commands: ShellCommand[];
  /** The text went past the limits: the caller must not treat it as understood. */
  incomplete: boolean;
}

export function parseShell(source: string, ctx: ShellContext): ParsedShell {
  const commands: ShellCommand[] = [];
  if (source.length > MAX_LENGTH) return { commands, incomplete: true };
  try {
    new Reader(source, ctx, { vars: new Map(), cwd: ctx.cwd }, commands, 0).readList();
    return { commands, incomplete: false };
  } catch (error) {
    if (error instanceof TooComplex) return { commands, incomplete: true };
    throw error;
  }
}
