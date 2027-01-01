/** The real dashboard server, on a free port, with a temporary project. */

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  utimesSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '@mklamine/hawkeye-core';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createLink, createToken, isAllowedOrigin, type Role } from '../../server/access.js';
import {
  maskSettings,
  unmaskSettings,
  validateIngest,
  validateSettings,
} from '../../server/settings.js';
import { getDefaultConfig, saveConfig } from '../../config.js';
import { createDashboard, listen } from '../serve.js';

let root: string;
let project: string;
let store: GuardStore;
let storage: Storage;
let dashboard: ReturnType<typeof createDashboard>;
let base: string;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hawkeye-serve-')));
  project = join(root, 'project');
  mkdirSync(join(project, '.hawkeye'), { recursive: true });
  mkdirSync(join(root, 'files'));
  writeFileSync(join(root, 'files', 'index.html'), '<p>dashboard</p>');
  writeFileSync(join(root, 'private.txt'), 'private');
  store = new GuardStore(join(root, 'home'));
  storage = new Storage(join(project, '.hawkeye', 'traces.db'));
  dashboard = createDashboard({ project, storage, store, files: join(root, 'files') });
  base = `http://127.0.0.1:${await listen(dashboard.server, 0, '127.0.0.1')}`;
});
afterEach(() => {
  dashboard.close();
  storage.close();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const as = (role: Role) => ({
  authorization: `Bearer ${createToken(store, { name: `a ${role}`, role }, 1)}`,
});
const get = (path: string, headers: Record<string, string> = {}) =>
  fetch(base + path, { headers, redirect: 'manual' });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const config = () => join(project, '.hawkeye', 'config.json');

describe('pages', () => {
  it('keeps the pages it started with after an update, and says to restart', async () => {
    const updated = async () => (await (await get('/api/home', as('viewer'))).json()).updated;
    expect(await updated()).toBe(false);
    const file = join(root, 'files', 'index.html');
    writeFileSync(file, '<p>next version</p>');
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(await (await get('/apps')).text()).toBe('<p>dashboard</p>');
    expect(await updated()).toBe(true);
  });
});

describe('access', () => {
  it('gives nothing without signing in, except the health check', async () => {
    expect((await get('/api/health')).status).toBe(200);
    for (const path of ['/api/sessions', '/api/settings', '/api/overview', '/api/audit'])
      expect((await get(path)).status, path).toBe(401);
    expect((await post('/api/stop', { target: '*' })).status).toBe(401);
    expect(store.stops()).toHaveLength(0);
  });

  it('signs in with a link that works once, and a cookie that scripts cannot read', async () => {
    const code = createLink(store, { name: 'lea', role: 'operator' });
    const reply = await get(`/login?code=${code}`);
    const cookie = reply.headers.get('set-cookie')!;
    expect(cookie).toMatch(/HttpOnly; SameSite=Strict/);
    const me = await get('/api/me', { cookie: cookie.split(';')[0]! });
    expect(await me.json()).toEqual({ name: 'lea', role: 'operator' });
    expect((await get(`/login?code=${code}`)).headers.get('set-cookie')).toBeNull();
    // A link is not a token.
    const other = createLink(store, { name: 'lea', role: 'admin' });
    expect((await get('/api/me', { authorization: `Bearer ${other}` })).status).toBe(401);
  });

  it('keeps only a hash of the secrets', () => {
    const token = createToken(store, { name: 'ci', role: 'viewer' }, 1);
    expect(readFileSync(join(root, 'home', 'guard.db-wal')).includes(token)).toBe(false);
  });

  it('lets each role do its part only', async () => {
    writeFileSync(
      join(project, '.hawkeye', 'hook-sessions.json'),
      JSON.stringify({ 'session-1': { hawkeyeSessionId: 'hawk-1' } }),
    );
    const statuses = async (role: Role) => [
      (await get('/api/overview', as(role))).status,
      (await post('/api/stop', { target: 'session-1' }, as(role))).status,
      (await post('/api/settings', getDefaultConfig(), as(role))).status,
    ];
    expect(await statuses('viewer')).toEqual([200, 403, 403]);
    expect(await statuses('operator')).toEqual([200, 200, 403]);
    expect(await statuses('admin')).toEqual([200, 200, 200]);
  });

  it('stops the agent session behind a Hawkeye id, and says when there is none', async () => {
    writeFileSync(
      join(project, '.hawkeye', 'hook-sessions.json'),
      JSON.stringify({ 'session-1': { hawkeyeSessionId: 'hawk-1' } }),
    );
    expect((await post('/api/stop', { target: 'hawk-1' }, as('operator'))).status).toBe(200);
    expect(store.stops().map((stop) => stop.target)).toEqual(['session-1']);
    expect((await post('/api/stop', { target: 'gone' }, as('operator'))).status).toBe(404);
  });

  it('refuses other sites, even with a valid token', async () => {
    const headers = as('admin');
    expect((await get('/api/me', { ...headers, origin: 'https://evil.example' })).status).toBe(403);
    expect((await get('/api/me', { ...headers, origin: 'http://localhost:3000' })).status).toBe(
      403,
    );
    expect((await get('/api/me', { ...headers, origin: base })).status).toBe(200);
    const form = await fetch(`${base}/api/stop`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'text/plain' },
      body: '{"target":"*"}',
    });
    expect(form.status).toBe(415);
  });

  it('protects the live channel', async () => {
    const opens = (headers: Record<string, string>) =>
      new Promise((done) => {
        const socket = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers });
        socket.on('open', () => done(true));
        socket.on('error', () => done(false));
      });
    expect(await opens({})).toBe(false);
    expect(await opens(as('viewer'))).toBe(true);
  });

  it('compares the origin with the host', () => {
    const allowed = (origin?: string, host = 'localhost:4242') =>
      isAllowedOrigin({ headers: { host, ...(origin ? { origin } : {}) } });
    expect(allowed()).toBe(true);
    expect(allowed('http://localhost:4242')).toBe(true);
    expect(allowed('https://hawkeye.company.example', 'hawkeye.company.example')).toBe(true);
    expect(allowed('http://localhost:3000')).toBe(false);
    expect(allowed('https://evil.example')).toBe(false);
    expect(allowed('null')).toBe(false);
  });
});

describe('security page', () => {
  it('approves and stops with the name of the person in the audit log', async () => {
    const id = store.requestApproval({
      fingerprint: 'f',
      project,
      session: 's',
      agent: 'codex',
      tool: 'Bash',
      action: 'git push --force',
      reason: 'rewrites history',
      score: 0.6,
    });
    const overview = await (await get('/api/overview', as('operator'))).json();
    expect(overview.approvals).toHaveLength(1);
    const path = `/api/approvals/${id}`;
    expect((await post(path, { approve: 'yes' }, as('operator'))).status).toBe(400);
    expect((await post(path, { approve: true }, as('operator'))).status).toBe(200);
    expect((await post(path, { approve: true }, as('operator'))).status).toBe(404);
    expect(store.entries({ kind: 'approval' })[0]!.actor).toBe('a operator');

    await post('/api/stop', { target: '*', reason: 'incident' }, as('operator'));
    expect(store.stopped('anything')?.reason).toBe('incident');
    await post('/api/resume', { target: '*' }, as('operator'));
    expect(store.stopped('anything')).toBeNull();
  });
});

describe('MCP servers', () => {
  it('shows which ones go through the proxy, without their secrets, and accepts a tool', async () => {
    writeFileSync(
      join(project, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          safe: { command: 'hawkeye', args: ['mcp-proxy', '--name', 'safe', '--', 'server'] },
          raw: { command: 'server', env: { TOKEN: 'very-secret' } },
          far: { type: 'http', url: 'https://mcp.example' },
        },
      }),
    );
    store.saveMcpTool('safe', 'read', 'hash', 'changed', 'Its definition changed');
    const text = await (await get('/api/mcp', as('viewer'))).text();
    expect(text).not.toContain('very-secret');
    expect(JSON.parse(text)).toMatchObject({
      servers: [
        { name: 'safe', kind: 'proxied' },
        { name: 'raw', kind: 'direct' },
        { name: 'far', kind: 'remote' },
      ],
      tools: [{ server: 'safe', tool: 'read', status: 'changed' }],
    });
    const body = { server: 'safe', tool: 'read' };
    expect((await post('/api/mcp/accept', body, as('operator'))).status).toBe(403);
    expect((await post('/api/mcp/accept', body, as('admin'))).status).toBe(200);
    expect(store.mcpTool('safe', 'read')?.status).toBe('ok');
  });
});

describe('policies.yml', () => {
  it('is reported when it is damaged', async () => {
    const problem = async () =>
      (await (await get('/api/overview', as('viewer'))).json()).policy.problem as string | null;
    writeFileSync(join(project, '.hawkeye', 'policies.yml'), 'rules: []');
    expect(await problem()).toBeNull();
    writeFileSync(join(project, '.hawkeye', 'policies.yml'), 'rules: [');
    expect(await problem()).toMatch(/policies\.yml/);
  });
});

describe('settings', () => {
  const secret = 'sk-test-0123456789';
  const address = 'https://hooks.example/services/T000/very-secret';

  it('never sends secrets to the browser, and keeps the keys when it saves', async () => {
    const saved = {
      ...getDefaultConfig(),
      apiKeys: { openai: secret },
      // Written by an older version.
      webhooks: [{ enabled: true, url: address, events: [] }],
      protection: { failMode: 'closed' },
    };
    writeFileSync(config(), JSON.stringify(saved));
    const text = await (await get('/api/settings', as('admin'))).text();
    expect(text).not.toContain(secret);
    expect(text).not.toContain('T000');

    expect((await post('/api/settings', JSON.parse(text), as('admin'))).status).toBe(200);
    expect(JSON.parse(readFileSync(config(), 'utf8'))).toMatchObject({
      apiKeys: { openai: secret },
      protection: { failMode: 'closed' },
    });
    // Nothing reads the old address any more, so it does not stay in the file.
    expect(readFileSync(config(), 'utf8')).not.toContain('T000');
  });

  it('keeps the settings it does not show, and never replaces a damaged file', async () => {
    writeFileSync(config(), JSON.stringify({ protection: { onFailure: 'closed' }, alerts: [] }));
    expect((await post('/api/settings', getDefaultConfig(), as('admin'))).status).toBe(200);
    expect(JSON.parse(readFileSync(config(), 'utf8'))).toMatchObject({
      protection: { onFailure: 'closed' },
      alerts: [],
    });
    writeFileSync(config(), '{ "guardrails": [');
    const reply = await post('/api/settings', getDefaultConfig(), as('admin'));
    expect(reply.status).toBe(400);
    expect(((await reply.json()) as { error: string }).error).toMatch(/JSON/);
    // The terminal menu starts from the defaults in this case, and saves through here.
    expect(() => saveConfig(project, getDefaultConfig())).toThrow(/not valid JSON/);
    expect(readFileSync(config(), 'utf8')).toBe('{ "guardrails": [');
  });

  it('refuses a hidden value that was edited, instead of losing it', async () => {
    writeFileSync(config(), JSON.stringify({ apiKeys: { openai: secret } }));
    const settings = await (await get('/api/settings', as('admin'))).json();
    settings.apiKeys.openai += 'x';
    expect((await post('/api/settings', settings, as('admin'))).status).toBe(400);
    expect(readFileSync(config(), 'utf8')).toContain(secret);
  });

  it('replaces and removes a secret when asked', () => {
    const current = { ...getDefaultConfig(), apiKeys: { openai: secret, mistral: 'm-secret-key' } };
    const masked = maskSettings(current);
    expect(
      unmaskSettings({ ...masked, apiKeys: { openai: 'new', mistral: '' } }, current).apiKeys,
    ).toEqual({ openai: 'new', mistral: '' });
  });

  it('checks what it receives', () => {
    expect(validateSettings(getDefaultConfig())).toBeNull();
    expect(validateSettings({})).toBeNull();
    expect(validateSettings([1])).toBe('Settings must be a JSON object');
    expect(validateSettings({ guardrails: 'x' })).toBe('guardrails must be an array');
    expect(validateSettings({ guardrails: [{ action: 'allow' }] })).toMatch(/action/);
    expect(validateSettings({ drift: { warningThreshold: 20, criticalThreshold: 30 } })).toMatch(
      /greater/,
    );
    expect(validateIngest({ session_id: 'a', cost_usd: 0.1 })).toBeNull();
    expect(validateIngest({})).toBeNull();
    for (const value of ['x', [1], null]) expect(validateIngest(value)).toMatch(/JSON object/);
    expect(validateIngest({ cost_usd: 'x' })).toBe('cost_usd must be a number');
    expect(validateIngest({ duration_ms: 'x' })).toBe('duration_ms must be a number');
    expect(validateIngest({ session_id: 1 })).toBe('session_id must be a string');
  });
});

describe('files', () => {
  it('serves the dashboard only', async () => {
    expect(await (await get('/')).text()).toContain('dashboard');
    for (const path of ['/..%2fprivate.txt', '/%2e%2e/private.txt', '/..%5cprivate.txt'])
      expect(await (await get(path)).text(), path).not.toContain('private');
    expect((await get('/')).headers.get('content-security-policy')).toContain("default-src 'self'");
  });

  it('does not revert a file outside the project', async () => {
    const outside = join(root, 'private.txt');
    const { session_id } = await (
      await post(
        '/api/ingest',
        {
          event_type: 'file_write',
          data: { path: outside, contentBefore: 'changed', contentAfter: 'private' },
        },
        as('operator'),
      )
    ).json();
    const events = storage.getEvents(session_id);
    const id = events.ok ? events.value[0]!.id : '';
    expect((await post('/api/revert', { event_id: id }, as('admin'))).status).toBe(403);
    expect(readFileSync(outside, 'utf8')).toBe('private');
  });

  it('refuses a body that is too large', async () => {
    const reply = await post('/api/ingest', { data: 'x'.repeat(6_000_000) }, as('operator')).then(
      (r) => r.status,
      () => 413,
    );
    expect(reply).toBe(413);
  });
});

describe('listen', () => {
  it('takes the next port and leaves the other program alone', async () => {
    const other = createServer((_, res) => res.end('other'));
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
    const { port } = other.address() as AddressInfo;
    const mine = createServer();
    try {
      expect(await listen(mine, port, '127.0.0.1')).toBeGreaterThan(port);
      expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe('other');
    } finally {
      mine.close();
      other.close();
    }
  });

  it('does not share a port with a program that localhost reaches first', async () => {
    // What an older Hawkeye does: it listens on every address, IPv6 included.
    const other = createServer((_, res) => res.end('other'));
    await new Promise<void>((done) => other.listen(0, done));
    const { port } = other.address() as AddressInfo;
    const mine = createServer((_, res) => res.end('mine'));
    try {
      const got = await listen(mine, port, '127.0.0.1');
      expect(got).toBeGreaterThan(port);
      expect(await (await fetch(`http://localhost:${got}`)).text()).toBe('mine');
    } finally {
      mine.close();
      other.close();
    }
  });
});

describe('inactive sessions', () => {
  it('are closed from their last event, not from their start', () => {
    const start = (id: string, startedAt: Date) =>
      storage.createSession({
        id,
        objective: id,
        startedAt,
        status: 'recording',
        metadata: { agent: 'test', workingDir: project },
        totalCostUsd: 0,
        totalTokens: 0,
        totalActions: 0,
      });
    const old = new Date(Date.now() - 3_600_000);
    start('quiet', old);
    start('busy', old);
    storage.appendEvent({
      id: 'e',
      sessionId: 'busy',
      timestamp: new Date(),
      type: 'command',
      data: { command: 'ls', args: [], cwd: project },
      durationMs: 1,
      costUsd: 0,
    });
    expect(storage.closeInactive(new Date(Date.now() - 1_800_000))).toEqual(['quiet']);
    expect(storage.sessionTotals('busy').counts.actions).toBe(1);
  });
});
