/**
 * Proves what a short Node script deletes, or proves nothing.
 *
 * A script that deletes one file and only prints the name of a sensitive one looks like a script
 * that deletes the sensitive one. This tells them apart, for the simplest scripts only.
 *
 * It does not look for tricks: it knows a few statements, and any other character, word or call
 * means that nothing is proved. So a variable as a target, a concatenation, an encoding, `eval`,
 * `chdir`, another module or a second program need no rule of their own.
 */

export interface DeletionProof {
  /** The code, exactly as Node receives it. */
  code: string;
  /** Paths as written in the script. */
  deletes: string[];
  writes: string[];
}

const DELETE = new Set(['rmSync', 'unlinkSync', 'rmdirSync']);
const WRITE = new Set(['writeFileSync', 'appendFileSync', 'mkdirSync']);
const READ = new Set(['existsSync', 'readFileSync', 'readdirSync', 'statSync']);
const FS = /^(node:)?fs$/;

/** No glob, no variable, no home, no `..`, no escape, nothing outside ASCII. */
const PLAIN_PATH = /^(?!(?:.*\/)?\.\.(?:\/|$))[\w@+,./-]+$/;

/**
 * The whole command line, and nothing else: an optional `cd` to an explicit folder, then `node` with
 * its code. The quotes are those where the shell changes nothing.
 */
const FOLDER = String.raw`(?:cd (?<cd>\.?\/[\w@+./-]*) && )?`;
const SHAPES = [
  String.raw`node (?:--input-type=module )?(?:-e|--eval) '(?<code>[^']*)'`,
  String.raw`node (?:--input-type=module )?(?:-e|--eval) "(?<code>[^"$\x60\\!]*)"`,
  String.raw`node (?:--input-type=module )?(?:- )?<<(?<q>['"])(?<tag>\w+)\k<q>\n(?<code>[\s\S]*?)\n\k<tag>`,
].map((shape) => new RegExp(`^${FOLDER}${shape}$`));

export function proveDeletion(source: string): DeletionProof | null {
  for (const shape of SHAPES) {
    const found = shape.exec(source.trim())?.groups;
    if (!found) continue;
    if (found.cd !== undefined && !PLAIN_PATH.test(found.cd)) return null;
    try {
      const { deletes, writes } = new Script(found.code!);
      return deletes.length > 0 ? { code: found.code!, deletes, writes } : null;
    } catch {
      return null;
    }
  }
  return null;
}

interface Token {
  kind: 'name' | 'text' | 'number' | 'sign' | 'end';
  value: string;
  /** First of its line. */
  first: boolean;
}

const TOKEN =
  /(?<space>\s+)|(?<name>[A-Za-z_]\w*)|(?<number>\d+)|(?<sign>[(){},;.:=*!])|'(?<one>(?:[^'\\\n]|\\[nt'"\\])*)'|"(?<two>(?:[^"\\\n]|\\[nt'"\\])*)"|`(?<three>[^`\\$]*)`/y;

function tokens(code: string): Token[] {
  const list: Token[] = [];
  let first = true;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < code.length) {
    const found = TOKEN.exec(code)?.groups;
    if (!found) throw new Error('unknown text');
    if (found.space !== undefined) {
      first ||= /[\n\r\u2028\u2029]/.test(found.space);
      continue;
    }
    const text = found.one ?? found.two ?? found.three;
    list.push(
      text !== undefined
        ? { kind: 'text', value: text, first }
        : found.name !== undefined
          ? { kind: 'name', value: found.name, first }
          : found.number !== undefined
            ? { kind: 'number', value: found.number, first }
            : { kind: 'sign', value: found.sign!, first },
    );
    first = false;
  }
  return [...list, { kind: 'end', value: '', first: true }];
}

/** Reads the script once. Throws at the first thing it does not know. */
class Script {
  readonly deletes: string[] = [];
  readonly writes: string[] = [];
  private readonly list: Token[];
  private at = 0;
  /** What each name of the script stands for: the `fs` module, one of its functions, or a value. */
  private readonly names = new Map<string, 'fs' | 'function' | 'value'>();

  constructor(code: string) {
    this.list = tokens(code);
    while (this.next.kind !== 'end') this.statement();
  }

  private get next(): Token {
    return this.list[this.at]!;
  }

  private take(kind: Token['kind'], value?: string): string {
    const token = this.next;
    if (token.kind !== kind || (value !== undefined && token.value !== value))
      throw new Error(`unexpected ${token.value}`);
    this.at++;
    return token.value;
  }

  private skip(value: string): boolean {
    if (this.next.kind === 'text' || this.next.value !== value) return false;
    this.at++;
    return true;
  }

  private finish(): void {
    if (this.skip(';') || this.next.first || this.next.value === '}') return;
    throw new Error('two statements on one line');
  }

  private statement(): void {
    if (this.skip(';')) return;
    if (this.skip('import')) this.imports();
    else if (this.skip('const')) this.constant();
    else if (this.skip('if')) return this.condition();
    else this.call();
    this.finish();
  }

  private declare(name: string, what: 'fs' | 'function' | 'value'): void {
    if (/^(console|require)$/.test(name) || this.names.has(name)) throw new Error('name reused');
    this.names.set(name, what);
  }

  private module(): void {
    if (!FS.test(this.take('text'))) throw new Error('another module');
  }

  /** `{ rmSync, existsSync }`, without new names for them. */
  private functions(): string[] {
    const found: string[] = [];
    while (!this.skip('}')) {
      const name = this.take('name');
      if (!DELETE.has(name) && !WRITE.has(name) && !READ.has(name))
        throw new Error('another function');
      found.push(name);
      if (this.next.value !== '}') this.take('sign', ',');
    }
    return found;
  }

  private imports(): void {
    if (this.skip('{')) for (const name of this.functions()) this.declare(name, 'function');
    else {
      if (this.skip('*')) this.take('name', 'as');
      this.declare(this.take('name'), 'fs');
    }
    this.take('name', 'from');
    this.module();
  }

  private constant(): void {
    const list = this.skip('{') ? this.functions() : null;
    const name = list ? '' : this.take('name');
    this.take('sign', '=');
    const loads = this.next.value === 'require' && this.list[this.at + 4]?.value !== '.';
    if (list || loads) {
      this.take('name', 'require');
      this.take('sign', '(');
      this.module();
      this.take('sign', ')');
      if (list) for (const item of list) this.declare(item, 'function');
      else this.declare(name, 'fs');
    } else {
      this.value();
      this.declare(name, 'value');
    }
  }

  /** `if (fs.existsSync("a")) fs.rmSync("a")` */
  private condition(): void {
    this.take('sign', '(');
    this.skip('!');
    this.value();
    this.take('sign', ')');
    if (!this.skip('{')) {
      this.call();
      return this.finish();
    }
    while (!this.skip('}')) {
      this.call();
      this.finish();
    }
  }

  private value(): void {
    const { kind, value } = this.next;
    if (kind === 'text' || kind === 'number' || /^(true|false)$/.test(value)) this.at++;
    else if (this.names.get(value) === 'value') this.at++;
    else if (this.call() !== 'read') throw new Error('not a value');
  }

  private options(): void {
    while (!this.skip('}')) {
      this.take('name');
      this.take('sign', ':');
      const { kind, value } = this.next;
      if (kind !== 'text' && kind !== 'number' && !/^(true|false)$/.test(value))
        throw new Error('an option known only at run time');
      this.at++;
      if (this.next.value !== '}') this.take('sign', ',');
    }
  }

  private call(): 'read' | 'change' {
    const name = this.take('name');
    if (name === 'console') {
      this.take('sign', '.');
      if (!/^(log|error|info|warn)$/.test(this.take('name'))) throw new Error('another function');
      this.take('sign', '(');
      while (!this.skip(')')) {
        this.value();
        if (this.next.value !== ')') this.take('sign', ',');
      }
      return 'change';
    }
    let called = name;
    if (name === 'require') {
      this.take('sign', '(');
      this.module();
      this.take('sign', ')');
    }
    if (name === 'require' || this.names.get(name) === 'fs') {
      this.take('sign', '.');
      called = this.take('name');
    } else if (this.names.get(name) !== 'function') throw new Error('unknown name');

    const changes = DELETE.has(called) ? this.deletes : WRITE.has(called) ? this.writes : null;
    if (!changes && !READ.has(called)) throw new Error('another function');
    this.take('sign', '(');
    const path = this.take('text');
    if (changes) {
      if (!PLAIN_PATH.test(path)) throw new Error('not a plain path');
      changes.push(path);
    }
    while (!this.skip(')')) {
      this.take('sign', ',');
      if (this.skip('{')) this.options();
      else this.value();
    }
    return changes ? 'change' : 'read';
  }
}
