/** The pages of the control room, asked to the real server on a temporary machine. */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '@mklamine/hawkeye-core';
import { verifyJournal } from '@mklamine/hawkeye-core/journal';
import { GuardStore, signal, type Signal } from '@mklamine/hawkeye-core/protection';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createToken, type Role } from '../../server/access.js';
import { createDashboard, listen } from '../serve.js';

let root: string;
let project: string;
let store: GuardStore;
let storage: Storage;
let dashboard: ReturnType<typeof createDashboard>;
let base: string;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hawkeye-control-')));
  project = join(root, 'project');
  mkdirSync(join(project, '.hawkeye'), { recursive: true });
  store = new GuardStore(join(root, 'home'));
  storage = new Storage(join(project, '.hawkeye', 'traces.db'));
  dashboard = createDashboard({ project, storage, store, files: root });
  base = `http://127.0.0.1:${await listen(dashboard.server, 0, '127.0.0.1')}`;
});
afterEach(() => {
  dashboard.close();
  storage.close();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const as = (role: Role, name = 'lea') => ({
  authorization: `Bearer ${createToken(store, { name, role }, 1)}`,
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const get = async (path: string, role: Role = 'viewer'): Promise<Json> => {
  const reply = await fetch(base + path, { headers: as(role) });
  expect(reply.status, path).toBe(200);
  return reply.json();
};
const post = async (path: string, body: unknown, role: Role = 'admin', name = 'lea') => {
  const reply = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...as(role, name) },
    body: JSON.stringify(body),
  });
  return { status: reply.status, body: (await reply.json()) as Json };
};

const request = (action = 'git push --force', score = 0.9) =>
  store.requestApproval({
    fingerprint: action,
    project,
    session: 's1',
    agent: 'claude-code',
    tool: 'Bash',
    action,
    reason: 'rewrites the history',
    score,
  });

describe('who may do what', () => {
  it('needs a role for every change', async () => {
    for (const path of ['/api/alerts/test', '/api/settings', '/api/mcp/accept'])
      expect((await post(path, {}, 'operator')).status, path).toBe(403);
    for (const path of ['/api/explain', '/api/approvals/00000000', '/api/unfreeze', '/api/stop'])
      expect((await post(path, {}, 'viewer')).status, path).toBe(403);
    expect((await fetch(`${base}/api/home`)).status).toBe(401);
  });

  it('shows who has access to an administrator only', async () => {
    expect((await get('/api/system')).access).toBeNull();
    expect((await get('/api/system', 'admin')).access.length).toBeGreaterThan(0);
  });
});

describe('home', () => {
  it('says that nothing is checked when no hook is installed', async () => {
    const home = await get('/api/home');
    expect(home.state).toMatchObject({ level: 'degraded', since: null });
    expect(home.next.command).toBe('hawkeye hooks install');
    expect(home.approvals).toEqual([]);
  });

  it('shows a freeze with its author, and the request that waits', async () => {
    request('git push', 0.6);
    request();
    store.freeze('incident', 'omar');
    const home = await get('/api/home');
    expect(home.state).toMatchObject({ level: 'frozen', title: 'Every change is frozen' });
    // The most serious first.
    expect(home.approvals[0]).toMatchObject({ action: 'git push --force' });
    expect(Date.parse(home.approvals[0].closesAt)).toBeGreaterThan(Date.now());
    expect(home.next.page).toBe('/approvals');
  });
});

describe('approvals', () => {
  it('keeps who answered, when and why', async () => {
    const id = request();
    const note = 'the branch is still used';
    expect((await post(`/api/approvals/${id}`, { approve: false, note }, 'operator')).status).toBe(
      200,
    );
    const { pending, closed } = await get('/api/approvals');
    expect(pending).toEqual([]);
    expect(closed[0]).toMatchObject({
      id,
      status: 'refused',
      decidedBy: 'lea',
      answer: `Refused: ${note}`,
    });
    expect(store.entries({ kind: 'approval' })[0]!.seq).toBe(closed[0].entry);
  });
});

describe('activity', () => {
  it('filters on what is written, the agent, the risk and the rule', async () => {
    const add = (agent: string, action: string, ...signals: Signal[]) =>
      store.append({
        kind: 'decision',
        actor: agent,
        agent,
        tool: 'Bash',
        action,
        decision: signals.length > 0 ? 'deny' : 'allow',
        score: signals[0]?.score ?? 0,
        signals,
      });
    add('a', 'kubectl get pods');
    add('b', 'kubectl delete pod x', signal('delete_critical', 'pod x'));
    const find = async (query: string) =>
      (await get(`/api/activity?${query}`)).entries.map((e: Json) => e.action);
    expect(await find('q=PODS')).toEqual(['kubectl get pods']);
    expect(await find('agent=b')).toEqual(['kubectl delete pod x']);
    expect(await find('risk=0.5')).toEqual(['kubectl delete pod x']);
    expect(await find('rule=delete_critical')).toHaveLength(1);
    expect(await find('rule=destruction')).toHaveLength(1);
    expect(await find('kind=decision&limit=1')).toEqual(['kubectl delete pod x']);
    const page = await get('/api/activity?kind=decision&limit=1');
    expect(page.more).toBe(true);
    expect(page.facets.agents).toEqual(['a', 'b']);
  });
});

describe('guardrails', () => {
  it('never shows a suggested rule as if it was in force', async () => {
    const cost = async (): Promise<Json> => {
      const now = await get('/api/guardrails');
      return { own: now.ownRules, ...now.guardrails.find((g: Json) => g.id === 'cost') };
    };
    expect((await get('/api/settings')).guardrails).toEqual([]);
    expect(await cost()).toMatchObject({ own: 0, state: 'off' });

    const { suggestedRules } = await get('/api/system');
    const settings = { ...(await get('/api/settings')), guardrails: suggestedRules };
    expect((await post('/api/settings', settings)).status).toBe(200);
    // Both pages now say the same thing, and it is what the engine applies.
    expect((await get('/api/settings')).guardrails).toEqual(suggestedRules);
    expect(await cost()).toMatchObject({ own: suggestedRules.length, state: 'on' });
    expect((await cost()).yours).toContain('$5 per session');
  });
});

describe('proofs', () => {
  it('checks the journal now, not what it remembers', async () => {
    store.append({ kind: 'decision', actor: 'a', decision: 'deny' });
    // One token for both: creating another would add an entry, and write the position again.
    const headers = as('viewer');
    const read = async (path: string): Promise<Json> =>
      (await fetch(`${base}${path}`, { headers })).json();
    expect((await read('/api/journal/verify')).ok).toBe(true);
    writeFileSync(join(root, 'home', 'audit.head'), '{"seq":99,"hash":"x"}');
    expect(await read('/api/journal/verify')).toMatchObject({ ok: false });
    // The home cannot say "protected" beside that answer.
    expect((await read('/api/home')).state.level).toBe('degraded');
  });

  it('exports a file that anybody can check', async () => {
    store.append({ kind: 'decision', actor: 'a', decision: 'deny', action: 'x' });
    const { text, key, entries } = await get('/api/journal/export');
    expect(verifyJournal(text, key)).toMatchObject({ ok: true, entries });
    expect(verifyJournal(text.replace('"x"', '"y"'), key).ok).toBe(false);
  });

  it('writes the report and rebuilds an incident', async () => {
    const seq = store.append({ kind: 'decision', actor: 'a', session: 's', decision: 'deny' });
    store.append({ kind: 'injection', actor: 'a', session: 's' });
    const { found, related } = await get(`/api/journal/incident?event=${seq}`);
    expect(found.seq).toBe(seq);
    expect(related.some((e: Json) => e.kind === 'injection')).toBe(true);
    expect((await get('/api/journal/report?days=7')).text).toContain('#');
  });

  it('keeps facts on this machine unless the person agrees', async () => {
    writeFileSync(
      join(project, '.hawkeye', 'config.json'),
      JSON.stringify({ drift: { provider: 'anthropic', model: 'm' } }),
    );
    const seq = store.append({ kind: 'decision', actor: 'a', decision: 'deny' });
    const reply = await post('/api/explain', { id: String(seq) }, 'operator');
    expect(reply.status).toBe(409);
    expect(reply.body.error).toContain('not on this machine');
  });
});
