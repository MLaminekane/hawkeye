/** A team server and a machine with an agent: two homes, two processes, real https. */

import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { Agent, request } from 'node:https';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
// @ts-expect-error plain JavaScript shared with the intrusion tests
import { createLab } from '../../../../scripts/intrusion/lab.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Lab = any;
let server: Lab;
let member: Lab;
let running: ChildProcess[] = [];
let url: string;

const DELETE = 'kubectl delete namespace production';
const POLICY = 'version: 1\nmode: enforce\napprovals: { waitSeconds: 25, from: team }\n';

function background(lab: Lab, args: string[], ready: RegExp): Promise<string> {
  const child = spawn(process.execPath, [lab.cli, ...args], {
    env: lab.env,
    cwd: lab.path('project'),
  });
  running.push(child);
  return new Promise((resolve, reject) => {
    let text = '';
    const read = (chunk: Buffer): void => {
      text += String(chunk);
      const found = ready.exec(text);
      if (found) resolve(found[1] ?? '');
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('exit', () => reject(new Error(text)));
  });
}
const until = async (check: () => unknown): Promise<void> => {
  const end = Date.now() + 15_000;
  while (!check()) {
    if (Date.now() > end) throw new Error('it never happened');
    await new Promise((r) => setTimeout(r, 200));
  }
};
const store = <T>(lab: Lab, use: (store: GuardStore) => T): T => {
  const open = new GuardStore(lab.env.HAWKEYE_HOME);
  try {
    return use(open);
  } finally {
    open.close();
  }
};
const invitation = (): string[] =>
  server.person(['team', 'invite', 'laptop']).stdout.trim().split(' ').slice(1);

beforeEach(async () => {
  server = createLab({ policy: POLICY });
  member = createLab();
  url = await background(
    server,
    ['team', 'serve', '--name', 'localhost', '--host', '127.0.0.1', '--port', '0'],
    /(https:\S+)/,
  );
});
afterEach(async () => {
  await Promise.all(
    running
      .filter((child) => child.exitCode === null && child.signalCode === null)
      .map((child) => {
        const closed = new Promise((done) => child.once('close', done));
        child.kill();
        return closed;
      }),
  );
  running = [];
  server.remove();
  member.remove();
});

const post = (
  path: string,
  token: string,
  body: unknown,
): Promise<{ status?: number; body: Record<string, unknown> }> =>
  new Promise((resolve, reject) => {
    const req = request(
      new URL(path, url),
      {
        method: 'POST',
        agent: new Agent({ rejectUnauthorized: false }),
        headers: { authorization: `Bearer ${token}` },
      },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () =>
          resolve({ status: res.statusCode, body: JSON.parse(text) as Record<string, unknown> }),
        );
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });

describe('team server', { timeout: 90_000 }, () => {
  it('answers, freezes and sets the policy of another machine, and keeps its log', async () => {
    const join = invitation();
    expect(join.slice(0, 2)).toEqual(['team', 'join']);
    // The one machine that runs agents only observes, until it joins.
    expect(member.person(join).stdout).toContain('Joined');
    expect(member.person(['governor', 'status', '--json']).stdout).toContain('"mode": "enforce"');
    // The code works once.
    expect(member.person(['team', 'leave']).code).toBe(0);
    expect(member.person(join).code).toBe(1);
    server.person(['team', 'remove', 'laptop']);
    member.person(invitation());
    await background(member, ['monitor'], /(started)/);

    const agent = member.agentAsync(DELETE);
    const mine = await member.pending();
    const asked = await server.pending();
    expect(asked).toMatchObject({
      action: DELETE,
      agent: 'claude-code',
      detail: { effect: 'destructive', facts: { machine: 'laptop' }, confirm: 'production' },
    });
    // The machine of the agent cannot answer itself.
    const here = member.person(['approve', mine.id, '--confirm', 'production']);
    expect(here.code).toBe(1);
    expect(here.stderr).toContain('team server');
    expect(server.person(['approve', asked.id, '--confirm', 'production']).code).toBe(0);
    expect((await agent.done).code).toBe(0);
    expect(member.cluster().namespaces.production).toBeUndefined();
    expect(member.journal().some((e: Lab) => /on the team server/.test(e.reason))).toBe(true);

    await until(() =>
      store(server, (s) =>
        s.entries({ kind: 'team', limit: 200 }).some((e) => e.detail?.kind === 'result'),
      ),
    );
    const kept = store(server, (s) => s.entries({ kind: 'team', limit: 200 }));
    expect(kept.every((e) => e.project?.startsWith('laptop:'))).toBe(true);
    expect(server.person(['journal', 'verify']).code).toBe(0);

    server.person(['freeze', 'incident']);
    await until(() => store(member, (s) => s.frozen()));
    expect(member.agent('kubectl scale deployment/web --replicas=0 -n sandbox').code).toBe(77);
    server.person(['unfreeze']);
    await until(() => !store(member, (s) => s.frozen()));
    server.person(['stop', '--all']);
    await until(() => store(member, (s) => s.stopped('lab-session')));
    expect(member.hook('Bash', { command: 'ls' }).out.continue).toBe(false);
    server.person(['resume', '--all']);
    await until(() => !store(member, (s) => s.stopped('lab-session')));

    server.apply(POLICY.replace('waitSeconds: 25', 'waitSeconds: 1'));
    await until(() => /version 2|waitSeconds: 1,/.test(member.person(['governor', 'show']).stdout));
    // A local file cannot replace it.
    writeFileSync(member.path('project/hawkeye.yaml'), 'version: 1\nmode: observe\n');
    expect(member.person(['governor', 'apply']).code).toBe(1);
    // And an older one does not stay.
    member.person(['governor', 'rollback']);
    await until(() => /waitSeconds: 1,/.test(member.person(['governor', 'show']).stdout));
  });

  it('gives a refusal of the team back to the agent', async () => {
    member.person(invitation());
    await background(member, ['monitor'], /(started)/);
    const agent = member.agentAsync(DELETE);
    const asked = await server.pending();
    server.person(['approve', asked.id, '--deny']);
    const run = await agent.done;
    expect(run.code).toBe(77);
    expect(run.stderr).toContain('refused');
    expect(member.cluster().namespaces.production).toBeDefined();
  });

  it('notices a log that was rewritten after it was sent', async () => {
    member.person(invitation());
    member.agent('kubectl get pods');
    const talk = async (): Promise<void> => {
      const child = await background(member, ['monitor'], /(started)/).then(() => running.at(-1)!);
      const before = store(server, (s) => s.entries({ kind: 'team' }).length);
      await until(
        () =>
          store(server, (s) => s.entries({ kind: 'team' }).length > before) ||
          server.person(['team', 'list']).stdout.includes('changed'),
      );
      child.kill();
      await new Promise((r) => child.on('close', r));
    };
    await talk();
    expect(server.person(['team', 'list']).stdout).not.toContain('changed');
    // Somebody who owns the account can rebuild a whole valid log. Not what the server has.
    store(member, (s) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { db } = s as any;
      const triggers = db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger'`)
        .pluck()
        .all();
      for (const name of triggers) db.exec(`DROP TRIGGER "${name}"`);
      db.prepare('DELETE FROM audit').run();
      for (let i = 0; i < 200; i++) s.append({ kind: 'error', actor: 'x', reason: 'clean' });
    });
    expect(member.person(['journal', 'verify']).code).toBe(0);
    await talk();
    expect(server.person(['team', 'list']).stdout).toContain('Its log was changed');
  });

  it('gives nothing to a machine that lies', async () => {
    const [, , , code] = invitation();
    const { body } = await post('/team/join', code!.split('.')[0]!, {});
    const token = body.token as string;
    const { id } = store(server, (s) => ({
      id: s.requestApproval({
        fingerprint: 'other',
        project: 'other-machine:/p',
        session: 's',
        agent: 'a',
        tool: 'kubectl',
        action: 'kubectl delete ns x',
        reason: 'r',
        score: 1,
      }),
    }));
    const sync = (more: object): ReturnType<typeof post> =>
      post('/team/sync', token, {
        version: '0',
        mode: 'observe',
        policy: null,
        proof: { seq: 0, hash: null },
        entries: [],
        requests: [],
        ...more,
      });
    // It names the request of somebody else, and says that it was approved.
    await sync({ requests: [{ id, status: 'approved', by: 'boss', ask: null }] });
    expect(store(server, (s) => s.approval(id)?.status)).toBe('pending');
    // It pretends that the policy of the server was removed, and that a person approved.
    const entry = { time: '2026-01-01', hash: 'h', actor: 'boss', tool: 'governor' };
    const lies = [
      { ...entry, seq: 1, kind: 'policy', reason: 'removed' },
      { ...entry, seq: 2, kind: 'result', agent: 'a' },
    ];
    expect((await sync({ entries: lies })).status).toBe(200);
    store(server, (s) => {
      expect(s.entries({ kind: 'policy' }).every((e) => e.actor !== 'boss')).toBe(true);
      expect(s.changesSince('2000')).toBe(0);
    });
    // The token of a machine opens nothing else.
    for (const path of ['/api/freeze', `/api/approvals/${id}`])
      expect((await post(path, token, { approve: true })).status).toBe(401);
    expect((await post('/team/sync', 'x'.repeat(43), {})).status).toBe(401);
    expect((await sync({ proof: null })).status).toBe(400);
    server.person(['team', 'remove', 'laptop']);
    expect((await sync({})).status).toBe(401);
  });

  it('sends nothing to a server with another certificate', async () => {
    const [, , address, code] = invitation();
    const [secret] = code!.split('.');
    const wrong = member.person(['team', 'join', address!, `${secret}.${'0'.repeat(64)}`]);
    expect(wrong.stderr).toContain('nothing was sent');
    // The invitation was not used up: the server never saw it.
    expect(member.person(['team', 'join', address!, code!]).code).toBe(0);
    // Later, somebody else answers at the same address.
    running[0]!.kill();
    await new Promise((r) => running[0]!.on('close', r));
    const other = createLab({ policy: 'version: 1\nmode: observe\n' });
    try {
      const { port } = new URL(url);
      await background(
        other,
        ['team', 'serve', '--name', 'localhost', '--host', '127.0.0.1', '--port', port],
        /(https:\S+)/,
      );
      await background(member, ['monitor'], /(Team server .*)/);
      const status = member.person(['team', 'status']).stdout;
      expect(status).toMatch(/Problem/);
      expect(member.person(['governor', 'status', '--json']).stdout).toContain('"enforce"');
      expect(readFileSync(other.path('home/.hawkeye/audit.head'), 'utf8')).toBeTruthy();
      expect(store(other, (s) => s.entries({ kind: 'team' }))).toEqual([]);
    } finally {
      running.at(-2)!.kill();
      other.remove();
    }
  });

  it('is out of reach for an agent', () => {
    for (const args of [
      ['team', 'leave'],
      ['team', 'invite', 'x'],
      ['team', 'join', url, 'x'],
    ])
      expect(member.person(args, { env: member.agentEnv }).code).toBe(1);
    expect(member.hook('Bash', { command: 'hawkeye team leave' }).decision).toBe('deny');
    expect(member.hook('Bash', { command: 'hawkeye team status' }).decision).toBe('allow');
  });
});
