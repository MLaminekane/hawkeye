import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '@mklamine/hawkeye-core';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDashboard, startProject } from '../commands/serve.js';
import { initProject } from '../commands/init.js';
import { openWork } from '../grants.js';
import { keys } from '../key-door.js';
import { createToken, type Role } from './access.js';

let root: string;
let store: GuardStore;
let storage: Storage;
let close: () => void;
let base: string;
const tokens = new Map<Role, string>();

const at = (...parts: string[]): string => join(root, ...parts);
const file = (...parts: string[]): string => readFileSync(at(...parts), 'utf8');

async function call(
  path: string,
  body?: unknown,
  { role = 'admin', project }: { role?: Role; project?: string } = {},
): Promise<{ status: number; body: any }> {
  const answer = await fetch(`${base}/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${tokens.get(role)}`,
      'content-type': 'application/json',
      ...(project ? { 'x-hawkeye-project': encodeURIComponent(project) } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: answer.status, body: await answer.json() };
}
const journal = (): string => JSON.stringify(store.entries({ limit: 1000 }));

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hawkeye-manage-')));
  for (const folder of ['home', 'shop', 'other', 'home/.hawkeye'])
    mkdirSync(at(folder), { recursive: true });
  // The hooks of the account, the traps and the list of bad packages stay in this folder.
  vi.stubEnv('HOME', at('home'));
  vi.stubEnv('HAWKEYE_HOME', at('home/.hawkeye'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', at('home/.claude'));
  vi.stubEnv('CODEX_HOME', at('home/.codex'));
  initProject(at('shop'));
  store = new GuardStore(at('home/.hawkeye'));
  storage = new Storage(at('shop/.hawkeye/traces.db'));
  for (const role of ['viewer', 'operator', 'admin'] as const)
    tokens.set(role, createToken(store, { name: 'lea', role }, 1));
  const dashboard = createDashboard({ project: at('shop'), storage, store, files: root });
  await new Promise<void>((done) => dashboard.server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(dashboard.server.address() as AddressInfo).port}`;
  close = dashboard.close;
});
afterEach(() => {
  close();
  storage.close();
  store.close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('projects and hooks', () => {
  it('discovers projects without changing them, then picks up new ones and respects exclusions', async () => {
    mkdirSync(at('other/first/.git'), { recursive: true });
    mkdirSync(at('other/private/.git'), { recursive: true });
    mkdirSync(at('other/first/sub'), { recursive: true });
    writeFileSync(at('other/first/sub/package.json'), '{}');
    const config = { mode: 'folder', root: at('other'), excluded: [at('other/private')] };
    expect((await call('projects/coverage', config)).status).toBe(200);
    expect(file('home/.codex/hooks.json')).toContain('--automatic');
    expect(file('home/.claude/settings.json')).toContain('--automatic');
    const listed = async () =>
      (await call('projects')).body.projects.map((p: { path: string }) => p.path);
    expect(await listed()).toEqual([at('shop'), at('other/first')]);
    expect(existsSync(at('other/first/.hawkeye'))).toBe(false);
    mkdirSync(at('other/second/.git'), { recursive: true });
    expect(await listed()).toContain(at('other/second'));
    expect((await call('projects/coverage', { ...config, root: '/' })).status).toBe(400);
    expect((await call('projects/coverage/stop', {})).status).toBe(200);
    expect(file('home/.claude/settings.json')).not.toContain('--automatic');
    expect(await listed()).toEqual([at('shop')]);
  });

  it('prepares a folder, connects the agents, and shows it', async () => {
    expect((await call('projects/folders?under=' + encodeURIComponent(at('oth')))).body).toEqual({
      folders: [at('other')],
    });
    expect((await call('projects/add', { folder: at('other') })).body.path).toBe(at('other'));
    expect(existsSync(at('other/.hawkeye/traces.db'))).toBe(true);
    expect(file('other/.gitignore')).toContain('.hawkeye/');

    const place = { target: 'claude', scope: 'local', project: at('other') };
    expect((await call('hooks/install', place)).status).toBe(200);
    expect(file('other/.claude/settings.local.json')).toContain('hook-handler');
    const { projects } = (await call('projects')).body;
    expect(projects.find((p: any) => p.path === at('other')).hooks).toMatchObject([
      { target: 'claude', scope: 'local', guards: true, failsClosed: true },
    ]);

    expect((await call('hooks/remove', place)).body.removed).toBeGreaterThan(0);
    expect(file('other/.claude/settings.local.json')).not.toContain('hook-handler');
    expect(journal()).toContain('its actions are no longer checked');
  });

  it('refuses the whole account, a file and a folder nobody added', async () => {
    writeFileSync(at('note.txt'), '');
    for (const folder of [at('home'), '/', at('note.txt'), at('nowhere'), 'relative', ''])
      expect((await call('projects/add', { folder })).status, folder).toBe(400);
    const place = { target: 'claude', scope: 'local', project: at('other') };
    expect((await call('hooks/install', place)).status).toBe(400);
    expect(existsSync(at('other/.claude'))).toBe(false);
  });

  it('answers about the project a page looks at, and only a known one', async () => {
    expect((await call('home', undefined, { project: at('other') })).status).toBe(410);
    expect((await call('freeze', {}, { project: at('other') })).status).toBe(410);
    await call('projects/add', { folder: at('other') });
    expect((await call('home', undefined, { project: at('other') })).body.project).toBe(
      at('other'),
    );
    expect((await call('home')).body.project).toBe(at('shop'));
    await call('work/start', { hours: 1, why: 'migration' }, { project: at('other') });
    expect(openWork(store, at('other'))).toMatchObject({ by: 'lea', why: 'migration' });
    expect(openWork(store, at('shop'))).toBeNull();
  });

  it('opens on a prepared project, and prepares only a folder a person went to', () => {
    expect(startProject(at('shop'), store, at('home'))).toBe(at('shop'));
    expect(startProject(at('home'), store, at('home'))).toBeNull();
    store.seen(at('shop'));
    expect(startProject(at('home'), store, at('home'))).toBe(at('shop'));
    expect(startProject(at('other'), store, at('home'))).toBe(at('shop'));
    expect(existsSync(at('other/.hawkeye'))).toBe(false);
  });
});

describe('who may do what', () => {
  it('keeps the changes for an admin, and lets an operator make it stricter', async () => {
    const place = { target: 'claude', scope: 'local' };
    for (const role of ['viewer', 'operator'] as const)
      for (const [path, body] of [
        ['hooks/install', place],
        ['projects/coverage', { mode: 'account', excluded: [] }],
        ['projects/coverage/stop', {}],
        ['work/start', { hours: 1 }],
        ['access/link', { name: 'eve', role: 'admin' }],
        ['keys/add', { name: 'openai', provider: 'openai', value: 'sk-123456789' }],
        ['projects/add', { folder: at('other') }],
        ['journal/prune', { days: 1 }],
      ] as const)
        expect((await call(path, body, { role })).status, `${role} ${path}`).toBe(403);
    await call('work/start', { hours: 1 });
    expect((await call('work/stop', {}, { role: 'operator' })).status).toBe(200);
    expect(openWork(store, at('shop'))).toBeNull();
    expect((await call('projects/folders?under=/', undefined, { role: 'viewer' })).status).toBe(
      403,
    );
    expect((await call('journal/raw?format=jsonl', undefined, { role: 'viewer' })).status).toBe(
      403,
    );
    expect((await call('people', undefined, { role: 'viewer' })).body.access).toBeNull();
  });

  it('wants the personal code for what lowers the protection', async () => {
    expect((await call('approvers/add', { name: 'eve', newCode: 'other-code' })).status).toBe(400);
    expect((await call('approvers/add', { name: 'lea', newCode: 'first-code' })).status).toBe(200);
    expect((await call('projects/coverage', { mode: 'account', excluded: [] })).status).toBe(403);
    expect((await call('projects/coverage/stop', {})).status).toBe(403);
    await call('hooks/install', { target: 'claude', scope: 'local' });
    const place = { target: 'claude', scope: 'local' };
    expect((await call('hooks/remove', place)).body.error).toBe('Type your approval code');
    expect((await call('hooks/remove', { ...place, code: 'wrong' })).status).toBe(403);
    expect((await call('work/start', { hours: 1 })).status).toBe(403);
    const endpoint = 'http://127.0.0.1:9/v1/traces';
    expect((await call('sessions/any/send', { endpoint })).body.error).toBe(
      'Type your approval code',
    );
    // A new person is vouched for by one who is there already.
    expect((await call('approvers/add', { name: 'eve', newCode: 'other-code' })).status).toBe(403);
    expect((await call('hooks/remove', { ...place, code: 'first-code' })).status).toBe(200);
    // Making it stricter needs nothing more.
    expect((await call('traps/plant', {})).status).toBe(200);
    expect(journal()).not.toContain('first-code');
  });
});

describe('secrets', () => {
  it('shows a pass, a token and a link once, and writes none of them', async () => {
    const { body } = await call('keys/add', {
      name: 'openai',
      provider: 'openai',
      value: 'sk-very-secret-value',
    });
    expect(body.settings).toMatch(/^OPENAI_API_KEY=hk-/);
    expect(keys(store)[0]).toMatchObject({ name: 'openai', project: at('shop'), by: 'lea' });
    const { token } = (await call('access/token', { name: 'ci', role: 'viewer', days: 3 })).body;
    const { code } = (await call('access/link', { name: 'sam', role: 'operator' })).body;
    const answer = await fetch(`${base}/login?code=${code}`, { redirect: 'manual' });
    expect(answer.headers.get('set-cookie')).toContain('hawkeye_session');

    const read = JSON.stringify([(await call('keys')).body, (await call('people')).body]);
    for (const secret of ['sk-very-secret-value', body.settings.match(/hk-\w+/)[0], token, code]) {
      expect(read).not.toContain(secret);
      expect(journal()).not.toContain(secret);
    }
    expect(journal()).toContain('Sign-in link made for sam, as operator');
  });

  it('says how many traps, never where', async () => {
    const { body } = await call('traps/plant', {});
    expect(Object.keys(body)).toEqual(['planted']);
    expect(body.planted).toBeGreaterThan(0);
    expect((await call('traps/remove', {})).body).toEqual({ removed: body.planted });
  });

  it('signs a policy, and never repeats a wrong key', async () => {
    const { privateKey, publicKey } = (await call('governor/keygen', {})).body;
    const source = 'version: 1\nmode: observe\n';
    const wrong = await call('governor/sign', { key: 'not-a-key-secret', source });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).not.toContain('secret');
    const { text } = (await call('governor/sign', { key: privateKey, source })).body;
    await call('governor/trust-signer', { name: 'boss', key: publicKey });
    expect((await call('policy/check', { source })).body.needsSignature).toEqual(['boss']);
    expect((await call('policy/check', { source: text })).body.signedBy).toBe('boss');
  });
});

describe('the rest of the terminal', () => {
  it('trusts only the settings the person read', async () => {
    const config = JSON.parse(file('shop/.hawkeye/config.json'));
    const write = (protection: object) =>
      writeFileSync(at('shop/.hawkeye/config.json'), JSON.stringify({ ...config, protection }));
    write({ trustedHosts: ['a.example'] });
    const { trust } = (await call('allowed')).body;
    expect(trust).toMatchObject({ trusted: false, needed: ['trustedHosts: a.example'] });
    write({ trustedHosts: ['a.example', 'b.example'] });
    expect((await call('trust', { hash: trust.hash })).status).toBe(400);
    const again = (await call('allowed')).body.trust;
    expect((await call('trust', { hash: again.hash })).status).toBe(200);
    expect((await call('allowed')).body.trust.trusted).toBe(true);
  });

  it('tests a command without running it', async () => {
    const { body } = await call('policy/test', { command: `touch ${at('ran')} && rm -rf ~` });
    expect(body.decision).toBe('deny');
    expect(existsSync(at('ran'))).toBe(false);
    expect(journal()).not.toContain('rm -rf');
  });

  it('puts an MCP server behind Hawkeye and back', async () => {
    const before = { mcpServers: { db: { command: 'node', args: ['db.js', '--ro'] } } };
    writeFileSync(at('shop/.mcp.json'), JSON.stringify(before));
    await call('mcp/proxy', { server: 'db' });
    expect((await call('mcp')).body.servers).toEqual([{ name: 'db', kind: 'proxied' }]);
    expect((await call('mcp/proxy', { server: 'db' })).status).toBe(400);
    await call('mcp/direct', { server: 'db' });
    expect(JSON.parse(file('shop/.mcp.json'))).toEqual(before);
    expect((await call('mcp/proxy', { server: 'constructor' })).status).toBe(400);
  });

  it('writes the shared rules, and refuses a file that is not one', async () => {
    expect((await call('policies/create', {})).status).toBe(200);
    expect((await call('policies/create', {})).status).toBe(400);
    const { text } = (await call('policies/file')).body;
    expect((await call('policies/replace', { source: text })).status).toBe(200);
    for (const source of ['', 'hello', 'version: "9"\nname: x\nrules: []\n'])
      expect((await call('policies/replace', { source })).status, source).toBe(400);
  });

  it('knows a bad package once a person added it', async () => {
    writeFileSync(at('shop/package.json'), '{"dependencies":{"left-bad":"1.2.3"}}');
    expect((await call('packages/scan', {})).body.threats).toEqual([]);
    await call('packages/add', { value: 'left-bad@1.2.3' });
    expect((await call('packages/scan', {})).body.threats).toHaveLength(1);
    expect((await call('packages/add', { value: 'nothing' })).status).toBe(400);
    expect((await call('packages/update', { url: 'http://list.example' })).status).toBe(400);
  });

  it('gives the journal and checks a copy', async () => {
    const { text, key } = (await call('journal/export')).body;
    expect((await call('journal/check', { text, key })).body).toMatchObject({
      ok: true,
      before: null,
    });
    const changed = text.replace('viewer', 'admin ');
    expect((await call('journal/check', { text: changed, key })).body.ok).toBe(false);
    expect((await call('journal/raw?format=ocsf')).body.count).toBeGreaterThan(0);
    expect((await call('journal/prune', { days: 0 })).status).toBe(400);
    expect((await call('journal/prune', { days: 30 })).body).toEqual({ removed: 0 });
  });

  it('starts a session again and saves it', async () => {
    const id = '11111111-2222-3333-4444-555555555555';
    storage.createSession({
      id,
      objective: 'Fix the shop',
      startedAt: new Date(),
      status: 'recording',
      metadata: { agent: 'claude-code', workingDir: at('shop') },
      totalCostUsd: 0,
      totalTokens: 0,
      totalActions: 0,
    } as never);
    expect((await call(`sessions/${id}/file?format=html`)).body.text).toContain('Fix the shop');
    expect((await call(`sessions/${id}/file?format=otlp`)).body.text).toContain('resourceSpans');
    const again = (await call(`sessions/${id}/restart`, {})).body.id;
    expect((await call(`sessions/${again}`)).body.objective).toBe('Fix the shop');
    expect((await call(`sessions/${id}/send`, { endpoint: 'file:///etc' })).status).toBe(400);
  });
});
