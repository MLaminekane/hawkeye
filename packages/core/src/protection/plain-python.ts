/**
 * Reads a Python script that only works on text: it opens files, replaces words and writes them
 * back. Agents write many of them to change code, and that code can hold any dangerous word.
 *
 * In such a script a text is data and never runs. To be sure of it, this lists what it knows, like
 * `deletion.ts`: one other name, attribute or import, and the script is judged as before.
 */

const WORDS = new Set(
  'def return for in if elif else while and or not is None True False assert global nonlocal break continue pass with as import from lambda raise try except finally'.split(
    ' ',
  ),
);
/** What can be called or named without being defined in the script. None of them runs a text. */
const BUILTINS = new Set(
  'open print len str int float bool list dict set tuple range enumerate zip sorted reversed min max sum any all isinstance repr map filter Exception ValueError KeyError IndexError AssertionError SystemExit AttributeError FileNotFoundError'.split(
    ' ',
  ),
);
/** The other names of Python itself. `x = exec` would hide one, so they are never a variable here. */
const REFUSED = new Set(
  'abs aiter anext ascii bin breakpoint bytearray bytes callable chr classmethod compile complex delattr dir divmod eval exec frozenset getattr globals hasattr help input iter locals memoryview next object oct pow property round setattr slice staticmethod super type vars exit quit copyright credits license'.split(
    ' ',
  ),
);
const MODULES = new Set('re json sys textwrap string collections itertools pathlib'.split(' '));
const IMPORTED = new Set('Path dedent indent Counter defaultdict OrderedDict'.split(' '));
/** `remove`, `unlink`, `system`, `glob` and the rest are left out on purpose. */
const ATTRIBUTES = new Set(
  (
    'read write readlines writelines read_text write_text close splitlines split rsplit join strip lstrip rstrip ' +
    'replace count index rindex find rfind startswith endswith lower upper title capitalize partition rpartition ' +
    'removeprefix removesuffix append extend insert pop sort reverse items keys values get setdefault update add ' +
    'copy group groups start end span sub subn search match fullmatch findall finditer compile escape M S I X ' +
    'MULTILINE DOTALL IGNORECASE VERBOSE dumps loads dump load stdin stdout stderr argv exit flush Path dedent ' +
    'indent Counter defaultdict OrderedDict name stem suffix parent isdigit isalpha isspace zfill ljust rjust'
  ).split(' '),
);

const TOKEN =
  /(?<space>[ \t\r\n]+|\\\n|#[^\n]*)|(?<prefix>[rRbBuUfF]{0,2})(?:'''(?<a>(?:\\[^]|(?!''')[^\\])*)'''|"""(?<b>(?:\\[^]|(?!""")[^\\])*)"""|'(?<c>(?:\\[^]|[^'\\\n])*)'|"(?<d>(?:\\[^]|[^"\\\n])*)")|(?<name>[A-Za-z_]\w*)|(?<number>\d[\w.]*)|(?<sign>[()[\]{},:.;=+\-*/%<>!|&~^])/y;

interface Token {
  kind: 'text' | 'name' | 'number' | 'sign';
  value: string;
}

const SIMPLE: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\n': '' };

function value(prefix: string, body: string): string {
  const kind = prefix.toLowerCase();
  // `f"{…}"` runs what is between the braces: a plain name only.
  if (kind.includes('f') && /[{}]/.test(body.replace(/\{\{|\}\}|\{[A-Za-z_]\w*\}/g, '')))
    throw new Error('code in a text');
  if (kind.includes('r')) return body;
  return body.replace(
    /\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|([0-7]{1,3})|([^]))/g,
    (all, ...g) => {
      const [x, u, octal, letter] = g as (string | undefined)[];
      if (x ?? u) return String.fromCharCode(parseInt((x ?? u)!, 16));
      if (octal) return String.fromCharCode(parseInt(octal, 8));
      // `\N{…}` and `\U…` could spell a path.
      if (/[NU]/.test(letter!)) throw new Error('unknown escape');
      return SIMPLE[letter!] ?? (/['"\\]/.test(letter!) ? letter! : (all as string));
    },
  );
}

function tokens(code: string): Token[] {
  const list: Token[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < code.length) {
    const found = TOKEN.exec(code)?.groups;
    if (!found) throw new Error('unknown character');
    if (found.space !== undefined) continue;
    const text = found.a ?? found.b ?? found.c ?? found.d;
    if (text !== undefined) list.push({ kind: 'text', value: value(found.prefix ?? '', text) });
    else if (found.name) list.push({ kind: 'name', value: found.name });
    else if (found.number) list.push({ kind: 'number', value: found.number });
    else list.push({ kind: 'sign', value: found.sign! });
  }
  return list;
}

/** Every text of the script, those joined with `+` included, or null when nothing is certain. */
export function plainPython(code: string): string[] | null {
  let list: Token[];
  try {
    list = tokens(code);
  } catch {
    return null;
  }
  const at = (i: number): string => (list[i]?.kind === 'text' ? '' : (list[i]?.value ?? ''));
  const known = new Set<string>();
  const used = new Set<string>();

  for (let i = 0; i < list.length; i++) {
    const { kind, value: word } = list[i]!;
    if (kind !== 'name') continue;
    const before = at(i - 1);
    const after = at(i + 1);
    if (before === '.') {
      if (!ATTRIBUTES.has(word)) return null;
    } else if (word === 'import' || word === 'from') {
      const from = word === 'from';
      if (!MODULES.has(at(i + 1))) return null;
      i++;
      if (from) {
        if (at(++i) !== 'import') return null;
      } else known.add(at(i));
      // The names that follow, `as` included.
      for (;;) {
        if (from) {
          if (!IMPORTED.has(at(++i))) return null;
          known.add(at(i));
        }
        if (at(i + 1) === 'as') {
          i += 2;
          if (list[i]?.kind !== 'name') return null;
          known.add(at(i));
        }
        if (at(i + 1) !== ',') break;
        i++;
        if (!from) {
          if (!MODULES.has(at(++i))) return null;
          known.add(at(i));
        }
      }
    } else if (WORDS.has(word)) {
      continue;
    } else if (/^__/.test(word) || REFUSED.has(word)) {
      return null;
    } else {
      used.add(word);
      // Given a value, or a parameter, or the name of a keyword argument.
      const gives =
        (after === '=' && at(i + 2) !== '=') ||
        ['def', 'as', 'global', 'nonlocal'].includes(before);
      if (gives) known.add(word);
    }
  }
  // Names given by `for a, b in`, `a, b = …`, `def f(a, *b)` and `lambda a:`.
  for (let i = 0; i < list.length; i++) {
    const word = at(i);
    let end = i;
    if (word === 'for') while (end < list.length && at(end) !== 'in') end++;
    else if (word === 'def') while (end < list.length && at(end) !== ':') end++;
    else if (word === 'lambda') while (end < list.length && at(end) !== ':') end++;
    for (let j = i + 1; j < end; j++)
      if (list[j]!.kind === 'name' && ![':', '='].includes(at(j - 1))) known.add(at(j));
    if (word === ',' && list[i - 1]?.kind === 'name') {
      let j = i;
      while ([',', '*'].includes(at(j)) || list[j]?.kind === 'name') j++;
      if (at(j) === '=' && at(j + 1) !== '=') {
        let k = j - 1;
        while (k >= 0 && ([',', '*'].includes(at(k)) || list[k]!.kind === 'name')) {
          // One value by line: `a, b = …`. A call before it would end the list.
          if (list[k]!.kind === 'name' && !WORDS.has(at(k))) known.add(at(k));
          k--;
        }
      }
    }
  }
  // A name that is both a builtin we do not list and a variable stays a variable of the script.
  for (const word of used) if (!known.has(word) && !BUILTINS.has(word)) return null;

  const texts: string[] = [];
  let joined = '';
  let parts = 0;
  const flush = (): void => {
    if (parts > 1) texts.push(joined);
    joined = '';
    parts = 0;
  };
  for (let i = 0; i < list.length; i++) {
    const token = list[i]!;
    if (token.kind === 'text') {
      texts.push(token.value);
      joined += token.value;
      parts++;
    } else if (token.value !== '+' || parts === 0) flush();
  }
  flush();
  return texts;
}
