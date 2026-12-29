/** Reads the few marks that our own report uses, so that a person does not read them. */

export type Block =
  | { kind: 'title'; level: number; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'text'; text: string };

const cells = (line: string): string[] =>
  line
    .replace(/^\||\|$/g, '')
    // A bar inside a cell is written `\|`.
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll('\\|', '|'));

export function readBlocks(text: string): Block[] {
  const out: Block[] = [];
  for (const line of text.split('\n')) {
    const last = out.at(-1);
    const title = /^(#{1,4}) (.+)$/.exec(line);
    if (line.trim() === '' || line === '---') out.push({ kind: 'text', text: '' });
    else if (title) out.push({ kind: 'title', level: title[1]!.length, text: title[2]! });
    else if (line.startsWith('- '))
      if (last?.kind === 'list') last.items.push(line.slice(2));
      else out.push({ kind: 'list', items: [line.slice(2)] });
    else if (line.startsWith('|'))
      if (last?.kind !== 'table') out.push({ kind: 'table', head: cells(line), rows: [] });
      else if (!/^\|[\s:|-]+\|$/.test(line)) last.rows.push(cells(line));
      else continue;
    else if (last?.kind === 'text' && last.text) last.text += ` ${line}`;
    else out.push({ kind: 'text', text: line });
  }
  return out.filter((block) => block.kind !== 'text' || block.text);
}

/** `code` and plain words, one after the other. */
export const readSpans = (text: string): { code: boolean; text: string }[] =>
  text
    .split(/(`[^`]+`)/)
    .filter(Boolean)
    .map((part) =>
      /^`[^`]+`$/.test(part)
        ? { code: true, text: part.slice(1, -1) }
        : { code: false, text: part.replace(/\*\*(.+?)\*\*/g, '$1') },
    );
