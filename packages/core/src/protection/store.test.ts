import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GuardStore } from './store.js';

let home: string;
let store: GuardStore;
const raw = (use: (db: Database.Database) => void): void => {
  store.close();
  const db = new Database(join(home, 'guard.db'));
  use(db);
  db.close();
  store = new GuardStore(home);
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'hawkeye-store-'));
  store = new GuardStore(home);
});
afterEach(() => {
  store.close();
  rmSync(home, { recursive: true, force: true });
});

describe('GuardStore', () => {
  it('opens a database of version 1 and still verifies it', () => {
    store.append({ kind: 'decision', actor: 'a', action: 'ls' });
    raw((db) => {
      db.exec('ALTER TABLE audit DROP COLUMN detail; ALTER TABLE approvals DROP COLUMN detail');
      db.exec('PRAGMA user_version = 1');
    });
    store.append({ kind: 'approval', actor: 'a', detail: { approval: 'q' } });
    expect(store.verify()).toMatchObject({ ok: true, entries: 2 });
    expect(store.entries()[0]!.detail).toEqual({ approval: 'q' });
  });

  it('notices a changed detail', () => {
    store.append({ kind: 'approval', actor: 'a', detail: { approval: 'q' } });
    raw((db) => {
      db.exec(`DROP TRIGGER audit_no_update; UPDATE audit SET detail = NULL`);
    });
    expect(store.verify()).toMatchObject({ ok: false, brokenAt: 1 });
  });

  it('covers one run only when the request says so, whatever the person chooses', () => {
    const id = store.requestApproval({
      fingerprint: 'f',
      project: '/p',
      session: 's',
      agent: 'claude-code',
      tool: 'Bash',
      action: 'node clean.js',
      reason: 'r',
      score: 1,
      detail: { resources: ['/p/out'], preview: '', onceOnly: true },
    });
    expect(store.decide(id, true, 'always', 'lea')).toMatchObject({ status: 'approved' });
    expect(store.approval(id)).toMatchObject({ decidedBy: 'lea', scope: 'once' });
    expect(store.consumeApproval('f', 's')).toBe('once');
    expect(store.consumeApproval('f', 's')).toBeNull();
  });

  it('freezes without stopping the sessions', () => {
    store.freeze('incident', 'lea');
    expect(store.frozen()).toMatchObject({ by: 'lea', reason: 'incident' });
    expect(store.stops()).toEqual([]);
    expect(store.stopped('s')).toBeNull();
    expect(store.unfreeze('lea')).toBe(true);
    expect(store.frozen()).toBeNull();
  });

  it('notices a sealed value changed from outside', () => {
    store.seal('policy', 'enforce');
    expect(store.unseal('policy')).toBe('enforce');
    expect(store.unseal('nothing')).toBeNull();
    store.set('policy', store.get('policy')!.replace('enforce', 'observe'));
    expect(() => store.unseal('policy')).toThrow('changed outside');
    // A seal cannot be moved to another name either.
    store.seal('a', '1');
    store.set('b', store.get('a')!);
    expect(() => store.unseal('b')).toThrow('changed outside');
  });
});
