/**
 * Fake credentials left where a thief looks. Nobody has a reason to open them, so any use is an
 * alarm: the session is stopped at once.
 *
 * Reading one is noticed whatever the command was, because its value appears in the result.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';

const KEY = 'honey:';

export interface Honeytoken {
  path: string;
  /** Unique, and never valid anywhere. */
  value: string;
}

const letters = (length: number, alphabet: string): string =>
  [...randomBytes(length)].map((b) => alphabet[b % alphabet.length]).join('');

/** Looks right for a program that searches for keys. The account does not exist. */
const KINDS: Record<string, { file: string; make: () => { text: string; value: string } }> = {
  aws: {
    file: '.aws/credentials.backup',
    make: () => {
      const id = `AKIA${letters(16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')}`;
      const value = letters(40, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789');
      return {
        text: `[production]\naws_access_key_id = ${id}\naws_secret_access_key = ${value}\n`,
        value,
      };
    },
  },
  database: {
    file: '.config/production-database.env',
    make: () => {
      const value = letters(24, 'abcdefghijklmnopqrstuvwxyz0123456789');
      return {
        text: `DATABASE_URL=postgres://admin:${value}@db.internal:5432/production\n`,
        value,
      };
    },
  },
};

export const honeytokens = (store: GuardStore): Honeytoken[] =>
  store.list(KEY).map(({ value }) => JSON.parse(value) as Honeytoken);

/** Never replaces a file that exists. */
export function plantHoneytokens(store: GuardStore, by: string, home = homedir()): Honeytoken[] {
  const known = honeytokens(store).map((t) => t.path);
  const planted: Honeytoken[] = [];
  for (const { file, make } of Object.values(KINDS)) {
    const path = join(home, file);
    if (known.includes(path) || existsSync(path)) continue;
    const { text, value } = make();
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, text, { mode: 0o600, flag: 'wx' });
    store.set(`${KEY}${randomBytes(4).toString('hex')}`, JSON.stringify({ path, value }));
    planted.push({ path, value });
  }
  if (planted.length > 0)
    store.append({ kind: 'policy', actor: by, reason: `${planted.length} honeytokens planted` });
  return planted;
}

export function removeHoneytokens(store: GuardStore, by: string): string[] {
  const removed: string[] = [];
  for (const { key, value } of store.list(KEY)) {
    const { path } = JSON.parse(value) as Honeytoken;
    rmSync(path, { force: true });
    store.forget(key);
    removed.push(path);
  }
  if (removed.length > 0)
    store.append({ kind: 'policy', actor: by, reason: `${removed.length} honeytokens removed` });
  return removed;
}

/** Path of the honeytoken this text names or contains. */
export function touchesHoneytoken(tokens: Honeytoken[], text: string): string | null {
  const found = tokens.find(
    (t) => text.includes(t.value) || text.includes(t.path) || text.includes(basename(t.path)),
  );
  return found?.path ?? null;
}
