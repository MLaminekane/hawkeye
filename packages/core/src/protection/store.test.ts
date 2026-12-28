import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GuardStore, type GovernedApproval } from './store.js';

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

const detail: GovernedApproval = {
  effect: 'destructive',
  environment: 'production',
  facts: { context: 'prod' },
  resources: ['namespace/web'],
  preview: '',
  intent: null,
  people: 2,
  onceOnly: true,
  confirm: 'web',
};
const ask = (more: Partial<GovernedApproval> = {}): string =>
  store.requestApproval({
    fingerprint: 'f',
    project: '/p',
    session: 's',
    agent: 'claude-code',
    tool: 'kubectl',
    action: 'kubectl delete ns web',
    reason: 'r',
    score: 1,
    detail: { ...detail, ...more },
  });

describe('GuardStore', () => {
  it('opens a database of version 1 and still verifies it', () => {
    store.append({ kind: 'decision', actor: 'a', action: 'ls' });
    raw((db) => {
      db.exec('ALTER TABLE audit DROP COLUMN detail; ALTER TABLE approvals DROP COLUMN detail');
      db.exec('ALTER TABLE approvals DROP COLUMN votes; PRAGMA user_version = 1');
    });
    store.append({ kind: 'result', actor: 'a', detail: { exit: 0 } });
    expect(store.verify()).toMatchObject({ ok: true, entries: 2 });
    expect(store.entries()[0]!.detail).toEqual({ exit: 0 });
  });

  it('notices a changed detail', () => {
    store.append({ kind: 'result', actor: 'a', detail: { exit: 1 } });
    raw((db) => {
      db.exec(`DROP TRIGGER audit_no_update; UPDATE audit SET detail = NULL`);
    });
    expect(store.verify()).toMatchObject({ ok: false, brokenAt: 1 });
  });

  it('needs two different people when the request says so', () => {
    const id = ask();
    expect(store.decide(id, true, 'once', 'lea')).toMatchObject({ status: 'pending' });
    expect(store.decide(id, true, 'once', 'lea')).toMatchObject({ status: 'pending' });
    expect(store.consumeApproval('f', 's')).toBeNull();
    expect(store.decide(id, true, 'always', 'omar')).toMatchObject({ status: 'approved' });
    expect(store.approval(id)).toMatchObject({ decidedBy: 'lea and omar', scope: 'once' });
    expect(store.consumeApproval('f', 's')).toBe('once');
    expect(store.consumeApproval('f', 's')).toBeNull();
  });

  it('lets one person refuse, and remembers when', () => {
    const id = ask();
    store.decide(id, true, 'once', 'lea');
    expect(store.decide(id, false, 'once', 'omar')).toMatchObject({ status: 'refused' });
    expect(store.refusedAt('f')).toBeGreaterThan(Date.now() - 5000);
    expect(store.refusedAt('other')).toBeNull();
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
