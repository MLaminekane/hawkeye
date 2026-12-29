/**
 * Proves that a Python script only reads and writes text, or proves nothing.
 *
 * Agents often edit files with a short script that holds the old and the new text. That text can be
 * code that deletes or runs something: the script itself does not. This tells them apart.
 *
 * Like the proof of deletions, it does not look for tricks. It knows how Python separates words, the
 * members that are harmless and one module, `re`. Anything else outside a text means that nothing is
 * proved. What the script opens is judged elsewhere, as before.
 */

/**
 * What Python gives to every script and that could delete, run, load or reach something, or that
 * nobody needs here. Refused even when the script defines it: a definition that never runs would
 * leave the original in place. A test compares this list with the Python of the machine.
 */
export const REFUSED_NAMES: ReadonlySet<string> = new Set(
  'abs aiter anext ascii async await bin breakpoint bytearray bytes callable chr class classmethod compile complex copyright credits delattr dir divmod eval exec exit filter float format from frozendict frozenset getattr globals hasattr hash help hex id input issubclass iter license locals map memoryview next object oct ord pow property quit round sentinel setattr slice staticmethod super type vars'.split(
    ' ',
  ),
);

/** Of texts, lists, dictionaries, open files, matches, and of `re`. Not of paths: nothing gives one. */
const MEMBERS = new Set(
  'append close count DOTALL end endswith extend find findall finditer get group groups IGNORECASE index insert items join keys lower lstrip MULTILINE pop read readlines replace rfind rstrip search sort split splitlines start startswith strip sub subn upper values write writelines'.split(
    ' ',
  ),
);

/**
 * Python reads some foreign letters as ordinary ones, so only ASCII is known outside a text. A name
 * that starts with `_`, an f-string or a line that goes on with `\` matches nothing.
 */
const TOKEN =
  /(?<space>[ \t\n]+)|(?<comment>#[^\n]*)|(?<text>(?<![A-Za-z0-9_])[rR]?(?:'''(?:[^\\]|\\[^])*?'''|"""(?:[^\\]|\\[^])*?"""|'(?!'')(?:[^'\\\n]|\\[^])*'|"(?!"")(?:[^"\\\n]|\\[^])*"))|(?<name>[A-Za-z][A-Za-z0-9_]*)|(?<number>\d+(?![A-Za-z_]))|(?<sign>[()[\]{},:;.=+\-*/%<>!&|])/y;

export function onlyEditsText(code: string): boolean {
  // A comment at the top can change how Python reads the rest.
  if (/\r/.test(code) || /^[ \t\f]*#.*coding[:=]/m.test(code)) return false;
  const words: { name: boolean; value: string }[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < code.length) {
    const found = TOKEN.exec(code)?.groups;
    if (!found) return false;
    if (found.space === undefined && found.comment === undefined)
      words.push({ name: found.name !== undefined, value: found.name ?? found.sign ?? '' });
  }
  return words.every(({ name, value }, i) => {
    if (!name) return true;
    if (words[i - 1]?.value === '.') return MEMBERS.has(value);
    if (value !== 'import') return !REFUSED_NAMES.has(value);
    const after = words[i + 2];
    const alone = !after || (after.name ? after.value !== 'as' : after.value === ';');
    // First of all: later, the script could have written a file with that name.
    return i === 0 && words[1]?.value === 're' && alone;
  });
}
