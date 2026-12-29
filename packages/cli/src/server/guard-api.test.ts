import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { addApprover } from '../approvers.js';
import { GuardApi } from './guard-api.js';

let home: string;
let store: GuardStore;
let api: GuardApi;
const lea = { name: 'lea', role: 'operator' as const };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'hawkeye-api-'));
  store = new GuardStore(home);
  api = new GuardApi(store, home, { getSession: () => ({ ok: true, value: null }) });
});
afterEach(() => {
  store.close();
  rmSync(home, { recursive: true, force: true });
});

const request = (): string =>
  store.requestApproval({
    fingerprint: 'f',
    project: home,
    session: 's',
    agent: 'a',
    tool: 'Bash',
    action: 'git push --force',
    reason: 'r',
    score: 1,
  });

it('accepts an answer once', () => {
  const path = `/api/approvals/${request()}`;
  expect(api.post(path, { approve: 'yes' }, lea)).toMatchObject({ status: 400 });
  expect(api.post(path, { approve: true }, lea)).toMatchObject({ status: 200 });
  expect(api.post(path, { approve: true }, lea)).toMatchObject({ status: 404 });
});

it('only counts registered approvers, once there are some', () => {
  addApprover(store, 'omar', 'omar-code', 'omar');
  const path = `/api/approvals/${request()}`;
  expect(api.post(path, { approve: true }, lea)).toMatchObject({ status: 403 });
  store.freeze('x', 'lea');
  expect(api.post('/api/unfreeze', {}, lea)).toMatchObject({ status: 403 });
  // Refusing is always possible.
  expect(api.post(path, { approve: false }, lea)).toMatchObject({ status: 200 });
});
