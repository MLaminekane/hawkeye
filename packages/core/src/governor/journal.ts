/**
 * Journal files that anybody can check without Hawkeye and without its secret key.
 *
 * The log inside `guard.db` is chained with a private key. An export uses a public chain instead:
 * each line holds the SHA-256 of the previous one, and the last line is signed with Ed25519.
 * `scripts/verify-journal.mjs` checks the same format with nothing but Node.
 */

import { createHash, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { stable } from './stable.js';

const FORMAT = 'hawkeye-journal';

export interface JournalHeader {
  created: string;
  machine: string;
  /** Result of the check of the private chain when the file was written. */
  source: { ok: boolean; problem: string | null };
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

export function publicKeyText(key: KeyObject): string {
  return key.export({ type: 'spki', format: 'der' }).toString('base64');
}

export function writeJournal(entries: object[], header: JournalHeader, key: KeyObject): string {
  const lines = [
    stable({ format: FORMAT, version: 1, ...header, key: publicKeyText(createPublicKey(key)) }),
  ];
  for (const entry of entries) lines.push(stable({ entry, previous: sha(lines.at(-1)!) }));
  const end = { entries: entries.length, previous: sha(lines.at(-1)!) };
  const signature = sign(null, Buffer.from(stable(end)), key).toString('base64');
  lines.push(stable({ end, signature }));
  return `${lines.join('\n')}\n`;
}

export interface JournalCheck {
  ok: boolean;
  entries: number;
  problem: string | null;
  /** First line that does not match. */
  line: number | null;
  /** Key that signed the file. Compare it with the one the owner of the machine gave you. */
  key: string | null;
  header: JournalHeader | null;
}

export function verifyJournal(text: string, expectedKey?: string): JournalCheck {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  const out: JournalCheck = {
    ok: false,
    entries: 0,
    problem: null,
    line: null,
    key: null,
    header: null,
  };
  const fail = (problem: string, line: number | null = null): JournalCheck => ({
    ...out,
    problem,
    line,
  });
  try {
    const header = JSON.parse(lines[0] ?? '') as JournalHeader & {
      format?: string;
      version?: number;
      key?: string;
    };
    if (header.format !== FORMAT || header.version !== 1 || !header.key)
      return fail('this is not a Hawkeye journal', 1);
    out.key = header.key;
    out.header = { created: header.created, machine: header.machine, source: header.source };
    if (expectedKey && expectedKey.trim() !== header.key)
      return fail('signed by another key than the one you expect', 1);
    for (let i = 1; i < lines.length - 1; i++) {
      const { previous, entry } = JSON.parse(lines[i]!) as { previous?: string; entry?: unknown };
      if (!entry || previous !== sha(lines[i - 1]!))
        return fail(`line ${i} was changed, or a line is missing after it`, i);
      out.entries++;
    }
    const last = JSON.parse(lines.at(-1)!) as {
      end?: { entries: number; previous: string };
      signature?: string;
    };
    if (lines.length < 2 || !last.end || !last.signature)
      return fail('the end of the file is missing', lines.length);
    if (last.end.previous !== sha(lines.at(-2)!))
      return fail(`line ${lines.length - 1} was changed`, lines.length - 1);
    if (last.end.entries !== out.entries) return fail('entries are missing', lines.length);
    const key = createPublicKey({
      key: Buffer.from(header.key, 'base64'),
      type: 'spki',
      format: 'der',
    });
    if (!verify(null, Buffer.from(stable(last.end)), key, Buffer.from(last.signature, 'base64')))
      return fail('the signature is not valid', lines.length);
    return { ...out, ok: true };
  } catch (error) {
    return fail(`the file is damaged: ${error instanceof Error ? error.message : String(error)}`);
  }
}
