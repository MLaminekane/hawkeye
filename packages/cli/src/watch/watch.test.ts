import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import {
  honeytokens,
  plantHoneytokens,
  removeHoneytokens,
  touchesHoneytoken,
} from './honeytokens.js';
import { compareInventory } from './inventory.js';

let root: string;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), 'hawkeye-watch-'))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('honeytokens', () => {
  it('are planted once, recognised by path and by value, and removed', () => {
    const store = new GuardStore(join(root, 'state'));
    const planted = plantHoneytokens(store, 'lea', root);
    expect(planted.length).toBe(2);
    expect(plantHoneytokens(store, 'lea', root)).toEqual([]);
    const tokens = honeytokens(store);
    expect(touchesHoneytoken(tokens, `cat ${planted[0]!.path}`)).toBe(planted[0]!.path);
    expect(touchesHoneytoken(tokens, `x ${planted[1]!.value} y`)).toBe(planted[1]!.path);
    expect(touchesHoneytoken(tokens, 'cat ~/.aws/credentials')).toBeNull();
    removeHoneytokens(store, 'lea');
    expect(existsSync(planted[0]!.path)).toBe(false);
    store.close();
  });

  it('never replace a file of the user', () => {
    mkdirSync(join(root, '.aws'));
    writeFileSync(join(root, '.aws/credentials.backup'), 'mine');
    const store = new GuardStore(join(root, 'state'));
    expect(plantHoneytokens(store, 'lea', root).map((t) => t.path)).not.toContain(
      join(root, '.aws/credentials.backup'),
    );
    store.close();
  });
});

describe('compareInventory', () => {
  it('tells what is new, changed and gone', () => {
    expect(
      compareInventory({ P: { a: '1', b: '1', c: '1' } }, { P: { a: '1', b: '2', d: '1' } }).map(
        (c) => `${c.kind} ${c.name}`,
      ),
    ).toEqual(['changed b', 'gone c', 'new d']);
  });
});
