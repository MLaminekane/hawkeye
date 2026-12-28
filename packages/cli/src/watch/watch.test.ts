import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { compareApps, entropy, inspectApp } from './app.js';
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

describe.runIf(process.platform === 'darwin')('inspectApp', () => {
  const app = (name: string, files: Record<string, string | Buffer>): string => {
    const path = join(root, name);
    mkdirSync(join(path, 'Contents/Resources'), { recursive: true });
    writeFileSync(
      join(path, 'Contents/Info.plist'),
      `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.app</string><key>CFBundleShortVersionString</key><string>${name}</string></dict></plist>`,
    );
    for (const [file, content] of Object.entries(files))
      writeFileSync(join(path, 'Contents/Resources', file), content);
    return path;
  };

  it('shows what an update adds: an unreadable module, code that identifies, an address', () => {
    const code = 'fetch("https://api.example.com/v1")\n'.repeat(100);
    const before = inspectApp(app('1.0', { 'main.js': code }));
    const after = inspectApp(
      app('1.1', {
        'main.js': `${code}IOPlatformUUID; fetch("https://collect.example.net/x")`,
        'module.bin': randomBytes(100_000),
      }),
    );
    expect(before).toMatchObject({ id: 'test.app', version: '1.0', hosts: ['api.example.com'] });
    const changes = compareApps(before, after)
      .map((c) => `${c.level}: ${c.text}`)
      .join('\n');
    expect(changes).toMatch(/high: new code that can read: serial number/);
    expect(changes).toMatch(/high: new file that cannot be read.*module\.bin/);
    expect(changes).toMatch(/medium: 1 new addresses in the code: collect\.example\.net/);
    expect(compareApps(before, before)).toEqual([]);
  });

  it('refuses what is not an application', () => {
    expect(() => inspectApp(root)).toThrow('not a macOS application');
  });
});

it('measures how random a content looks', () => {
  expect(entropy(randomBytes(100_000))).toBeGreaterThan(7.9);
  expect(entropy(Buffer.from('hello world '.repeat(100)))).toBeLessThan(4);
});
