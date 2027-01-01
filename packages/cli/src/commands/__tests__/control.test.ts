/** The pages of the control room, asked to the real server on a temporary machine. */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { Storage } from '@mklamine/hawkeye-core';
import { publicKeyText, verifyJournal } from '@mklamine/hawkeye-core/governor';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addApprover } from '../../governor/approvers.js';
import { holderOf } from '../../governor/passports.js';
import { activePolicy } from '../../governor/policy-store.js';
import { signSource, trustSignerKey } from '../../governor/signed.js';
import { createToken, type Role } from '../../server/access.js';
import { withDeadline } from '../../server/control-api.js';
import { destinations, summary } from '../../server/proof-api.js';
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
  // The hooks of the account are in the home folder: never those of the person who runs the tests.
  vi.stubEnv('HOME', join(root, 'home'));
  store = new GuardStore(join(root, 'home'));
  storage = new Storage(join(project, '.hawkeye', 'traces.db'));
  dashboard = createDashboard({ project, storage, store, files: root });
  base = `http://127.0.0.1:${await listen(dashboard.server, 0, '127.0.0.1')}`;
});
afterEach(() => {
  dashboard.close();
  storage.close();
  store.close();
  vi.unstubAllEnvs();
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
const ENFORCE = 'version: 1\nmode: enforce\n';

const governed = (action = 'kubectl delete ns web', score = 0.9) =>
  store.requestApproval({
    fingerprint: action,
    project,
    session: 's1',
    agent: 'claude-code',
    tool: 'kubectl',
    action,
    reason: 'deletes resources',
    score,
    detail: {
      effect: 'destructive',
      environment: 'production',
      facts: { context: 'prod' },
      resources: ['namespace/web'],
      preview: 'would delete namespace/web',
      intent: 'clean up',
      people: 1,
      onceOnly: true,
      confirm: null,
    },
  });

describe('who may do what', () => {
  it('needs a role for every change', async () => {
    for (const path of ['/api/policy/apply', '/api/policy/restore', '/api/passports'])
      expect((await post(path, {}, 'operator')).status, path).toBe(403);
    for (const path of ['/api/sentinel/accept', '/api/apps/accept', '/api/alerts/test'])
      expect((await post(path, {}, 'operator')).status, path).toBe(403);
    for (const path of ['/api/policy/check', '/api/explain', '/api/passports/00000000/revoke'])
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
    expect(home.next.page).toBe('/projects');
    expect(home.approvals).toEqual([]);
  });

  it('shows a freeze with its author, and the request that waits', async () => {
    governed();
    store.freeze('incident', 'omar');
    const home = await get('/api/home');
    expect(home.state).toMatchObject({ level: 'frozen', title: 'Every change is frozen' });
    expect(home.approvals[0].detail.preview).toContain('namespace/web');
    expect(home.next.page).toBe('/approvals');
  });
});

describe('approvals', () => {
  it('says how long the command still waits, and only when it waits', () => {
    const { policy } = activePolicy(store);
    const request = store.approval(governed())!;
    const waiting = withDeadline(request, policy);
    expect(Date.parse(waiting.waitsUntil!) - Date.parse(request.created)).toBe(
      policy.approvals.waitSeconds * 1000,
    );
    // A hook already answered no: nothing waits for the person.
    expect(withDeadline({ ...request, detail: null, tool: 'Bash' }, policy).waitsUntil).toBeNull();
    expect(withDeadline({ ...request, tool: 'network', detail: null }, policy).waitsUntil).not.toBe(
      null,
    );
  });

  it('keeps who answered, when and why', async () => {
    const id = governed();
    const note = 'the namespace is still used';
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
    const add = (agent: string, action: string, score: number, source: string) =>
      store.append({
        kind: 'decision',
        actor: agent,
        agent,
        tool: 'kubectl',
        action,
        decision: score > 0.8 ? 'deny' : 'allow',
        score,
        detail: { source },
      });
    add('a', 'kubectl get pods', 0, 'default for read');
    add('b', 'kubectl delete pod x', 0.9, 'rule "no deletes"');
    const find = async (query: string) =>
      (await get(`/api/activity?${query}`)).entries.map((e: Json) => e.action);
    expect(await find('q=PODS')).toEqual(['kubectl get pods']);
    expect(await find('agent=b')).toEqual(['kubectl delete pod x']);
    expect(await find('risk=0.5')).toEqual(['kubectl delete pod x']);
    expect(await find(`rule=${encodeURIComponent('rule "no deletes"')}`)).toHaveLength(1);
    expect(await find('kind=decision&limit=1')).toEqual(['kubectl delete pod x']);
    const page = await get('/api/activity?kind=decision&limit=1');
    expect(page.more).toBe(true);
    expect(page.facets.agents).toEqual(['a', 'b']);
  });
});

describe('policy', () => {
  it('checks a text without applying it', async () => {
    const good = await post('/api/policy/check', { source: ENFORCE }, 'operator');
    expect(good.body).toMatchObject({ valid: true, mode: 'enforce', impact: { total: 0 } });
    const wrong = await post('/api/policy/check', { source: 'version: 1\nmode: maybe\n' });
    expect(wrong.body.valid).toBe(false);
    expect(activePolicy(store).version).toBeNull();
  });

  it('applies, keeps the versions, and goes back', async () => {
    expect((await post('/api/policy/apply', { source: ENFORCE, base: null })).body.version).toBe(1);
    const observe = 'version: 1\nmode: observe\n';
    // Somebody who read an older version does not overwrite the new one.
    expect((await post('/api/policy/apply', { source: observe, base: null })).status).toBe(409);
    expect((await post('/api/policy/apply', { source: observe, base: 1 })).body.version).toBe(2);
    expect((await get('/api/policy')).mode).toBe('observe');
    expect((await post('/api/policy/restore', { version: 1 })).body.version).toBe(3);
    const now = await get('/api/policy');
    expect(now).toMatchObject({ mode: 'enforce', active: { restores: 1, by: 'lea' } });
    expect(now.versions).toHaveLength(3);
    expect((await get('/api/policy/versions/2')).source).toBe(observe);
  });

  it('never shows a suggested rule as if it was in force', async () => {
    const cost = async (): Promise<Json> => {
      const policy = await get('/api/policy');
      return { own: policy.ownRules, ...policy.guardrails.find((g: Json) => g.id === 'cost') };
    };
    expect((await get('/api/settings')).guardrails).toEqual([]);
    expect(await cost()).toMatchObject({ own: 0, state: 'off' });

    const { suggestedRules } = await get('/api/system');
    const settings = { ...(await get('/api/settings')), guardrails: suggestedRules };
    expect((await post('/api/settings', settings)).status).toBe(200);
    // Both pages now say the same thing, and it is what the engine applies.
    expect((await get('/api/settings')).guardrails).toEqual(suggestedRules);
    expect(await cost()).toMatchObject({ own: suggestedRules.length, state: 'on' });
    expect((await get('/api/agents')).budget.perSession).toBe(5);
  });

  it('says when the file differs from what is in force', async () => {
    writeFileSync(join(project, 'hawkeye.yaml'), ENFORCE);
    expect((await get('/api/policy')).file).toMatchObject({ same: false });
    await post('/api/policy/apply', { source: ENFORCE, base: null });
    expect((await get('/api/policy')).file).toMatchObject({ same: true });
  });

  it('needs the code of a registered person', async () => {
    addApprover(store, 'lea', 'lea-code', 'lea');
    const apply = (code?: string, name = 'lea') =>
      post('/api/policy/apply', { source: ENFORCE, base: null, code }, 'admin', name);
    expect((await apply()).status).toBe(403);
    expect((await apply('wrong-code')).status).toBe(403);
    expect((await apply('lea-code', 'somebody')).status).toBe(403);
    expect(activePolicy(store).version).toBeNull();
    expect((await apply('lea-code')).status).toBe(200);
  });

  it('refuses an unsigned text once a signer is trusted', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    trustSignerKey(store, 'security', publicKeyText(publicKey), 'lea');
    const base = null;
    expect((await post('/api/policy/apply', { source: ENFORCE, base })).status).toBe(403);
    const bundle = signSource(ENFORCE, privateKey);
    const forged = JSON.stringify({ ...bundle, source: 'version: 1\nmode: observe\n' });
    expect((await post('/api/policy/apply', { source: forged, base })).status).toBe(400);
    const signed = await post('/api/policy/apply', { source: JSON.stringify(bundle), base });
    expect(signed.status).toBe(200);
    expect((await get('/api/policy')).active.signedBy).toBe('security');
  });
});

describe('passports', () => {
  const wanted = {
    agent: 'deploy-bot',
    mandate: 'Deploy the demo',
    tools: ['kubectl'],
    environments: ['development'],
    effects: ['read', 'write'],
    budget: 5,
    hours: 8,
  };

  it('refuses one without a limit', async () => {
    for (const missing of [
      { agent: '' },
      { mandate: ' ' },
      { tools: [] },
      { environments: [] },
      { effects: [] },
      { budget: 0 },
      { hours: 0 },
    ])
      expect(
        (await post('/api/passports', { ...wanted, ...missing })).status,
        JSON.stringify(missing),
      ).toBe(400);
    expect((await get('/api/agents')).passports).toEqual([]);
  });

  it('gives the token once, for the person who signed in, and ends it at once', async () => {
    const { body } = await post('/api/passports', { ...wanted, owner: 'somebody else' });
    expect(body.token).toMatch(/^hkp_/);
    const list = await get('/api/agents');
    expect(list.passports[0]).toMatchObject({ owner: 'lea', problem: null, spent: 0, budget: 5 });
    expect(JSON.stringify(list)).not.toContain(body.token);
    const ended = await post(`/api/passports/${body.id}/revoke`, {}, 'operator', 'omar');
    expect(ended.body).toEqual({ ended: 1 });
    expect(holderOf(store, body.id).problem).toContain('revoked by omar');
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

  it('only accepts the scan that the person read', async () => {
    expect((await post('/api/sentinel/accept', { scan: 'x' })).status).toBe(409);
    expect((await get('/api/sentinel')).reference).toBe(false);
  });

  it('does not read a path that is not a known application', async () => {
    expect((await post('/api/apps/inspect', { path: '/etc/passwd' })).status).toBe(400);
    expect((await post('/api/apps/accept', { path: '/etc/passwd' })).status).toBe(409);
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

describe('small helpers', () => {
  it('finds the hosts of the journal', () => {
    const at = { time: '2026-01-01', decision: 'deny' };
    expect(
      destinations([
        { ...at, tool: 'network', action: 'connect api.example.test' },
        { ...at, tool: 'Bash', action: 'curl https://API.example.test/x', decision: 'allow' },
        { ...at, tool: 'Bash', action: 'ls' },
      ]),
    ).toEqual([{ host: 'api.example.test', times: 2, refused: 1, last: '2026-01-01' }]);
  });

  it('shortens the report of an application, and counts everything', () => {
    const file = (path: string, kind: string) => ({ path, kind, size: 1, hash: path });
    const report = {
      name: 'x',
      hosts: ['a'],
      files: [file('1', 'opaque'), file('2', 'wasm'), file('3', 'text')],
    } as Json;
    expect(summary(report)).toMatchObject({ files: 3, hostCount: 1, opaque: [{ path: '1' }] });
  });
});
