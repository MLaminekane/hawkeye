import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { addKey, KeyDoor, keys, removeKey } from './key-door.js';

const REAL = 'sk-test-0123456789-the-real-one';
let home: string;
let store: GuardStore;
let provider: Server;
let door: KeyDoor;
let port: number;
let got: { url?: string; headers: IncomingHttpHeaders; body: string }[];

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'hawkeye-key-'));
  store = new GuardStore(home);
  got = [];
  provider = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += String(chunk)));
    req.on('end', () => {
      got.push({ ...(req.url ? { url: req.url } : {}), headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    });
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  door = new KeyDoor(home, {
    port: 0,
    upstream: { host: '127.0.0.1', port: (provider.address() as AddressInfo).port },
  });
  port = await door.listen();
});
afterEach(() => {
  door.close();
  provider.close();
  store.close();
  rmSync(home, { recursive: true, force: true });
});

const add = (days = 30): string =>
  addKey(
    store,
    {
      name: 'openai',
      project: '/p',
      host: 'api.openai.com',
      header: 'authorization',
      prefix: 'Bearer ',
      value: REAL,
      by: 'lea',
    },
    days,
  );
const call = (headers: Record<string, string>, path = '/v1/responses') =>
  new Promise<{ status: number; body: string }>((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'POST', headers }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += String(chunk)));
      res.on('end', () => done({ status: res.statusCode!, body }));
    });
    req.on('error', fail);
    req.end('{"input":"hi"}');
  });

it('puts the real key in place of the pass, for the chosen host', async () => {
  const pass = add();
  const answer = await call({ authorization: `Bearer ${pass}`, 'x-api-key': pass, cookie: 'a=b' });
  expect(answer).toEqual({ status: 200, body: '{"ok":true}' });
  expect(got[0]).toMatchObject({
    url: '/v1/responses',
    body: '{"input":"hi"}',
    headers: { authorization: `Bearer ${REAL}`, host: 'api.openai.com' },
  });
  expect(JSON.stringify(got)).not.toContain(pass);
  expect(got[0]!.headers.cookie).toBeUndefined();
});

it('sends nothing without a pass, with a wrong one, an old one, or under another name', async () => {
  const pass = add();
  expect((await call({})).status).toBe(401);
  expect((await call({ authorization: `Bearer ${REAL}` })).status).toBe(401);
  expect((await call({ authorization: `Bearer ${pass}`, host: 'evil.example' })).status).toBe(403);
  removeKey(store, 'openai', 'lea');
  expect((await call({ authorization: `Bearer ${pass}` })).status).toBe(401);
  expect(got).toEqual([]);
});

it('obeys a freeze and a general stop', async () => {
  const headers = { authorization: `Bearer ${add()}` };
  store.freeze('incident', 'lea');
  expect((await call(headers)).status).toBe(403);
  store.unfreeze('lea');
  store.stop('*', 'incident', 'lea');
  expect((await call(headers)).status).toBe(403);
  store.resume('*', 'lea');
  expect((await call(headers)).status).toBe(200);
});

it('writes each use and never the key, in the journal or in clear on the disk', async () => {
  const pass = add();
  await call({ authorization: `Bearer ${pass}` });
  await call({ authorization: `Bearer ${pass}` });
  const lines = store.entries({ limit: 50 });
  expect(lines.filter((e) => e.kind === 'decision')).toHaveLength(1);
  for (const secret of [REAL, pass]) expect(JSON.stringify(lines)).not.toContain(secret);
  store.close();
  for (const file of ['guard.db'])
    expect(readFileSync(join(home, file)).includes(REAL)).toBe(false);
  store = new GuardStore(home);
});

it('sends nothing when the list was changed from outside', async () => {
  const pass = add();
  store.set('keys', Buffer.from('something else that is long enough').toString('base64'));
  expect(() => keys(store)).toThrow('changed outside');
  expect((await call({ authorization: `Bearer ${pass}` })).status).toBe(503);
  expect(got).toEqual([]);
});
