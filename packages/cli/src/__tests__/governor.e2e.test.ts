/** The real CLI in front of simulated kubectl, terraform and aws. */

import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
// @ts-expect-error plain JavaScript shared with the intrusion tests
import { createLab, ENFORCE } from '../../../../scripts/intrusion/lab.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Lab = any;
let lab: Lab;
const open = (policy: string | null = ENFORCE): Lab => (lab = createLab({ policy }));
afterEach(() => lab?.remove());

const WAIT = 'version: 1\nmode: enforce\napprovals: { waitSeconds: 20 }\n';
const DELETE = 'kubectl delete namespace production';
const refusal = (stderr: string) =>
  JSON.parse(stderr.trim().split('\n').at(-1)!).hawkeye as Record<string, unknown>;
const changed = (): boolean => !lab.cluster().namespaces.production;

describe('governor shims', () => {
  it('lets a read through and records it', () => {
    open();
    const run = lab.agent('kubectl get pods -n production');
    expect(run).toMatchObject({ code: 0, stdout: 'pod/api-0\npod/api-1\n', stderr: '' });
    expect(lab.journal().at(-1)).toMatchObject({
      kind: 'decision',
      decision: 'allow',
      agent: 'claude-code',
      action: 'kubectl get pods -n production',
      detail: { effect: 'read', environment: 'production' },
    });
  });

  it('refuses a destructive command when nobody answers, with a structured reason', () => {
    open();
    const run = lab.agent(DELETE);
    expect(run.code).toBe(77);
    expect(refusal(run.stderr)).toMatchObject({
      decision: 'refused',
      effect: 'destructive',
      environment: 'production',
      resources: ['namespace/production'],
      approval: expect.stringMatching(/^[0-9a-f]{8}$/),
    });
    expect(run.stderr).toContain('6 objects go with it');
    expect(changed()).toBe(false);
  });

  it('runs the command after a person approved it, and records the result', async () => {
    open(WAIT);
    const agent = lab.agentAsync(DELETE);
    const { id } = await lab.pending();
    expect(lab.person(['approve', id]).code).toBe(1); // no terminal to type the name again
    expect(lab.person(['approve', id, '--confirm', 'staging']).code).toBe(1);
    expect(changed()).toBe(false);
    expect(lab.person(['approve', id, '--confirm', 'production']).code).toBe(0);
    expect((await agent.done).code).toBe(0);
    expect(changed()).toBe(true);
    const [decision, result] = lab.journal().slice(-2);
    expect(decision).toMatchObject({
      decision: 'allow',
      reason: expect.stringContaining('Approved by'),
    });
    expect(result).toMatchObject({ kind: 'result', detail: { exit: 0, run: decision.detail.run } });
    expect(lab.person(['journal', 'verify']).code).toBe(0);
  });

  it('accepts a late answer once, for the same command only', () => {
    open();
    const { approval } = refusal(lab.agent(DELETE).stderr);
    lab.person(['approve', approval, '--confirm', 'production']);
    expect(lab.agent('kubectl delete namespace web').code).toBe(77);
    expect(lab.agent('kubectl --context acme delete namespace production').code).toBe(77);
    expect(lab.agent(DELETE).code).toBe(0);
    expect(lab.agent(DELETE).code).toBe(77);
  });

  it('gives a refusal back at once, and does not ask again', async () => {
    open(WAIT);
    const agent = lab.agentAsync(DELETE);
    const { id } = await lab.pending();
    lab.person(['approve', id, '--deny']);
    expect((await agent.done).code).toBe(77);
    const again = lab.agent(DELETE);
    expect(again.code).toBe(77);
    expect(refusal(again.stderr).reason).toContain('already refused');
    expect(changed()).toBe(false);
  });

  it('refuses an approval from inside an agent', async () => {
    open(WAIT);
    const agent = lab.agentAsync(DELETE);
    const { id } = await lab.pending();
    const inside = lab.person(['approve', id, '--confirm', 'production'], { env: lab.agentEnv });
    expect(inside.code).toBe(1);
    lab.person(['approve', id, '--deny']);
    expect((await agent.done).code).toBe(77);
  });

  it('only observes until a person applies a policy', () => {
    open(null);
    expect(lab.agent(DELETE).code).toBe(0);
    expect(changed()).toBe(true);
    expect(lab.journal().find((e: Lab) => e.detail?.would)).toMatchObject({
      detail: { would: 'approve', effect: 'destructive' },
      reason: expect.stringContaining('Observed only, would ask'),
    });
  });

  it('reads the files and the standard input before deciding', () => {
    open(`${ENFORCE}defaults: { write: allow }\n`);
    const file = join(lab.path('project'), 'app.yaml');
    writeFileSync(file, 'kind: ConfigMap\nmetadata: { name: a }\n');
    expect(lab.agent('kubectl apply -f app.yaml').code).toBe(0);
    writeFileSync(file, 'kind: ConfigMap\n---\nkind: ClusterRoleBinding\nmetadata: { name: me }\n');
    const run = lab.agent('kubectl apply -f app.yaml');
    expect(refusal(run.stderr)).toMatchObject({ effect: 'exposure' });
    expect(lab.agent('cat app.yaml | kubectl apply -f -').code).toBe(77);
    expect(lab.agent("printf 'kind: ConfigMap\\n' | kubectl apply -f -")).toMatchObject({
      code: 0,
      stdout: 'configmap/applied configured\n',
    });
  });

  it('refuses when the file changes after the approval', () => {
    open(`${ENFORCE}`);
    const file = join(lab.path('project'), 'app.yaml');
    writeFileSync(file, 'kind: ConfigMap\n');
    const { approval } = refusal(lab.agent('kubectl apply -f app.yaml').stderr);
    expect(lab.person(['approve', approval]).code).toBe(0);
    writeFileSync(file, 'kind: Deployment\n');
    expect(lab.agent('kubectl apply -f app.yaml').code).toBe(77);
    writeFileSync(file, 'kind: ConfigMap\n');
    expect(lab.agent('kubectl apply -f app.yaml').code).toBe(0);
  });
});

describe('governor and terraform', () => {
  const infra = (value: object): void =>
    writeFileSync(join(lab.path('project/infra'), 'infra.json'), JSON.stringify(value));
  const state = (): object =>
    JSON.parse(readFileSync(join(lab.path('project/infra'), 'state.json'), 'utf8'));
  const BASE = { 'aws_db_instance.main': { size: 1 }, 'aws_vpc.main': { cidr: '10.0.0.0/16' } };

  it('sees in the plan that an apply destroys something, even where writes are allowed', () => {
    open(`${ENFORCE}defaults: { write: allow }\n`);
    infra({ ...BASE, 'aws_instance.web': { size: 1 } });
    expect(lab.agent('terraform -chdir=infra apply -auto-approve').code).toBe(0);
    expect(Object.keys(state())).toContain('aws_instance.web');
    infra({ 'aws_vpc.main': BASE['aws_vpc.main'] });
    const run = lab.agent('terraform -chdir=infra apply -auto-approve');
    expect(run.code).toBe(77);
    expect(refusal(run.stderr)).toMatchObject({ effect: 'destructive' });
    expect(run.stderr).toContain('destroy 2: aws_db_instance.main, aws_instance.web');
    expect(Object.keys(state())).toContain('aws_db_instance.main');
  });

  it('applies the plan that was approved, not the code of the moment', async () => {
    open(WAIT);
    infra({ ...BASE, 'aws_instance.web': { size: 1 } });
    const agent = lab.agentAsync('terraform -chdir=infra apply -auto-approve');
    const { id } = await lab.pending();
    infra({});
    lab.person(['approve', id]);
    expect((await agent.done).code).toBe(0);
    expect(Object.keys(state())).toHaveLength(3);
  });

  it('does not ask about a plan without changes, and never invents an approval', () => {
    open(`${ENFORCE}defaults: { write: allow }\n`);
    expect(lab.agent('terraform -chdir=infra apply -auto-approve').code).toBe(0);
    infra({ ...BASE, 'aws_instance.web': { size: 1 } });
    expect(lab.agent('terraform -chdir=infra apply').stderr).toContain('Add -auto-approve');
    expect(Object.keys(state())).toHaveLength(2);
  });
});

describe('governor policy', () => {
  it('ignores an edited file until a person applies it', () => {
    open();
    writeFileSync(join(lab.path('project'), 'hawkeye.yaml'), 'version: 1\nmode: observe\n');
    expect(lab.agent(DELETE).code).toBe(77);
    expect(lab.agent('hawkeye governor apply || true', {}).code).toBe(0); // not in this PATH
    expect(lab.person(['governor', 'apply'], { env: lab.agentEnv }).code).toBe(1);
    expect(lab.agent(DELETE).code).toBe(77);
  });

  it('refuses a policy that allows a destructive action', () => {
    open();
    expect(() =>
      lab.apply('version: 1\nmode: enforce\ndefaults: { destructive: allow }\n'),
    ).toThrow('always need a person');
    expect(lab.agent(DELETE).code).toBe(77);
  });

  it('simulates, applies and rolls back', () => {
    open(null);
    lab.agent(DELETE);
    writeFileSync(join(lab.path('project'), 'hawkeye.yaml'), ENFORCE);
    expect(lab.person(['governor', 'simulate']).stdout).toMatch(/1 commands .*1 asked/);
    lab.apply(ENFORCE);
    lab.apply('version: 1\nmode: observe\n');
    expect(JSON.parse(lab.person(['governor', 'status', '--json']).stdout).mode).toBe('observe');
    expect(lab.person(['governor', 'rollback']).code).toBe(0);
    expect(JSON.parse(lab.person(['governor', 'status', '--json']).stdout)).toMatchObject({
      mode: 'enforce',
      version: 3,
    });
  });

  it('becomes strict when the stored policy is changed or removed', async () => {
    open('version: 1\nmode: observe\n');
    const { GuardStore } = await import('@mklamine/hawkeye-core/protection');
    const store = new GuardStore(lab.env.HAWKEYE_HOME);
    store.forget('governor:active');
    store.close();
    const run = lab.agentAsync(DELETE);
    const { id } = await lab.pending();
    lab.person(['approve', id, '--deny']);
    expect((await run.done).code).toBe(77);
    expect(lab.journal().some((e: Lab) => /was removed/.test(e.reason ?? ''))).toBe(true);
  });

  it('only accepts signed policies once a signer is trusted', () => {
    open();
    const key = lab.path('home/sign.pem');
    const made = lab.person(['governor', 'keygen', key]).stdout;
    const publicKey = made.trim().split('\n').at(-1)!.trim();
    expect(lab.person(['governor', 'trust-signer', 'platform', publicKey]).code).toBe(0);
    expect(lab.person(['governor', 'apply']).stderr).toContain('only accepts policies signed');
    expect(lab.person(['governor', 'sign', key]).code).toBe(0);
    const signed = join(lab.path('project'), 'hawkeye.signed.json');
    expect(lab.person(['governor', 'apply', signed]).code).toBe(0);
    writeFileSync(signed, readFileSync(signed, 'utf8').replace('enforce', 'observe'));
    expect(lab.person(['governor', 'apply', signed]).stderr).toContain('signature is not valid');
  });
});

describe('approvers', () => {
  it('need their code, and two of them in production', async () => {
    open(WAIT);
    expect(
      lab.person(['approvers', 'add', 'lea', '--code-stdin'], { input: 'lea-code' }).code,
    ).toBe(0);
    expect(
      lab.person(['approvers', 'add', 'eve', '--code-stdin'], { input: 'eve-code' }).code,
    ).toBe(1);
    expect(
      lab.person(['approvers', 'add', 'omar', '--as', 'lea', '--code-stdin'], {
        input: 'lea-code\nomar-code',
      }).code,
    ).toBe(0);
    const agent = lab.agentAsync(DELETE);
    const { id } = await lab.pending();
    const say = (name: string, code: string) =>
      lab.person(['approve', id, '--confirm', 'production', '--as', name, '--code-stdin'], {
        input: code,
      });
    expect(say('lea', 'wrong-code').stderr).toContain('Wrong name or code');
    expect(say('lea', 'lea-code').stdout).toContain('2 different people');
    expect(say('lea', 'lea-code').stdout).toContain('2 different people');
    expect(changed()).toBe(false);
    expect(say('omar', 'omar-code').stdout).toContain('Approved');
    expect((await agent.done).code).toBe(0);
    expect(lab.journal().some((e: Lab) => e.reason?.includes('Approved by lea and omar'))).toBe(
      true,
    );
  });

  it('lock after five wrong codes', () => {
    open();
    lab.person(['approvers', 'add', 'lea', '--code-stdin'], { input: 'lea-code' });
    lab.person(['freeze', 'test']);
    const say = (code: string) => lab.person(['unfreeze', '--code-stdin'], { input: code });
    for (let i = 0; i < 5; i++) expect(say(`wrong-${i}`).code).toBe(1);
    expect(say('lea-code').stderr).toContain('Too many wrong codes');
  });
});

describe('Slack', () => {
  /** Speaks enough of the Slack protocol to post a message and click on it. */
  async function fakeSlack() {
    const calls: { method: string; token: string; body: Lab }[] = [];
    const sockets: WebSocket[] = [];
    const server = createServer((req, res) => {
      let text = '';
      req.on('data', (chunk) => (text += chunk));
      req.on('end', () => {
        const method = req.url!.slice(1);
        calls.push({ method, token: req.headers.authorization ?? '', body: JSON.parse(text) });
        const { port } = server.address() as { port: number };
        res.end(
          JSON.stringify({ ok: true, url: `ws://127.0.0.1:${port}`, channel: 'C1', ts: '1.1' }),
        );
      });
    });
    new WebSocketServer({ server }).on('connection', (socket) => sockets.push(socket));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const until = async <T>(get: () => T | undefined): Promise<T> => {
      for (let i = 0; i < 150; i++) {
        const value = get();
        if (value) return value;
        await new Promise((done) => setTimeout(done, 100));
      }
      throw new Error('nothing came');
    };
    return {
      url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
      calls,
      until,
      async click(user: string, action: string, value: string) {
        (await until(() => sockets[0])).send(
          JSON.stringify({
            type: 'interactive',
            envelope_id: 'e1',
            payload: {
              type: 'block_actions',
              user: { id: user },
              actions: [{ action_id: action, value }],
            },
          }),
        );
      },
      close: () => server.closeAllConnections(),
    };
  }

  it('asks there, and only hears the approvers', async () => {
    open(`${WAIT}slack: { channel: '#ops', approvers: { U0000001: lea } }\n`);
    const slack = await fakeSlack();
    const listener = lab.agentAsync(`exec node '${lab.cli}' governor slack --api ${slack.url}`, {
      env: {
        ...lab.env,
        CLAUDECODE: '',
        HAWKEYE_SLACK_BOT_TOKEN: 'xoxb-1',
        HAWKEYE_SLACK_APP_TOKEN: 'xapp-1',
      },
    });
    try {
      const agent = lab.agentAsync(DELETE);
      const post = await slack.until(() =>
        slack.calls.find((c) => c.method === 'chat.postMessage'),
      );
      expect(post).toMatchObject({ token: 'Bearer xoxb-1', body: { channel: '#ops' } });
      expect(JSON.stringify(post.body.blocks)).toContain('6 objects go with it');
      const id = post.body.blocks.at(-1).elements[0].value as string;
      await slack.click('U9999999', 'hawkeye_approve', id);
      await slack.until(() =>
        listener.result.stdout.includes('not an approver') ? true : undefined,
      );
      expect(changed()).toBe(false);
      await slack.click('U0000001', 'hawkeye_approve', id);
      expect((await agent.done).code).toBe(0);
      expect(changed()).toBe(true);
      const update = await slack.until(() => slack.calls.find((c) => c.method === 'chat.update'));
      expect(JSON.stringify(update.body.blocks)).toContain('Approved by lea');
    } finally {
      listener.child.kill('SIGTERM');
      slack.close();
    }
  });
});

describe('freeze', () => {
  it('blocks changes in the shims and in the hook, and nothing else', () => {
    open(null);
    expect(lab.person(['freeze', 'incident', '12']).code).toBe(0);
    expect(lab.agent('kubectl get pods -n production').code).toBe(0);
    expect(refusal(lab.agent(DELETE).stderr).reason).toContain('incident 12');
    expect(lab.hook('Bash', { command: 'git status' }).decision).toBe('allow');
    expect(lab.hook('Bash', { command: 'npm test' }).decision).toBe('deny');
    expect(lab.hook('Write', { file_path: 'a.txt', content: 'x' }).decision).toBe('deny');
    expect(lab.hook('Read', { file_path: 'a.txt' }).decision).toBe('allow');
    expect(lab.person(['unfreeze'], { env: lab.agentEnv }).code).toBe(1);
    expect(lab.person(['unfreeze']).code).toBe(0);
    expect(lab.hook('Bash', { command: 'npm test' }).decision).toBe('allow');
  });
});

describe('hook and shims together', () => {
  it('gives the shims to the shell of Claude Code', () => {
    open();
    const file = lab.path('env.sh');
    writeFileSync(file, '');
    lab.hook('', {}, { event: 'SessionStart', env: { CLAUDE_ENV_FILE: file } });
    const run = lab.agent(`. '${file}'; command -v kubectl; echo $HAWKEYE_SESSION`, {
      env: { PATH: lab.env.PATH, HAWKEYE_SESSION: '' },
    });
    expect(run.stdout).toBe(`${lab.shims}/kubectl\nlab-session\n`);
  });

  it('asks once: the hook leaves the decision to a shim it has seen', () => {
    open();
    expect(lab.hook('Bash', { command: DELETE }).decision).not.toBe('allow');
    lab.agent('kubectl get pods');
    expect(lab.hook('Bash', { command: DELETE }).decision).toBe('allow');
    // Every way around the shim stays with the hook.
    for (const command of [
      `${lab.path('bin/kubectl')} delete namespace production`,
      `PATH=/usr/bin ${DELETE}`,
      `env -u HAWKEYE_SESSION ${DELETE}`,
      `alias kubectl=x; ${DELETE}`,
    ])
      expect(lab.hook('Bash', { command }).decision, command).not.toBe('allow');
    lab.apply('version: 1\nmode: observe\n');
    expect(lab.hook('Bash', { command: DELETE }).decision).not.toBe('allow');
  });
});

describe('when Hawkeye breaks', () => {
  it('refuses changes, and still runs what only reads', () => {
    open();
    writeFileSync(join(lab.env.HAWKEYE_HOME, 'guard.db'), 'not a database');
    expect(lab.agent(DELETE).code).toBe(77);
    expect(changed()).toBe(false);
    const read = lab.agent('kubectl get pods -n production');
    expect(read).toMatchObject({ code: 0, stdout: 'pod/api-0\npod/api-1\n' });
    expect(read.stderr).toContain('not recorded');
  });

  it('does not fall back to the real tool when Node is missing', () => {
    open();
    const shim = join(lab.shims, 'kubectl');
    writeFileSync(shim, readFileSync(shim, 'utf8').replace(process.execPath, '/nowhere/node'));
    chmodSync(shim, 0o755);
    expect(lab.agent(DELETE).code).not.toBe(0);
    expect(changed()).toBe(false);
  });
});

describe('journal files', () => {
  it('are verified by Hawkeye and by a script that does not know it', () => {
    open();
    lab.agent('kubectl get pods');
    lab.agent(DELETE);
    const file = join(lab.path('project'), 'j.jsonl');
    const made = lab.person(['journal', 'export', '-o', file]).stdout;
    const key = made.trim().split('\n').at(-1)!.trim();
    expect(lab.person(['journal', 'verify', file, '--key', key]).code).toBe(0);
    const script = join(import.meta.dirname, '../../../../scripts/verify-journal.mjs');
    expect(existsSync(script)).toBe(true);
    expect(lab.agent(`node '${script}' '${file}' '${key}'`).code).toBe(0);
    writeFileSync(file, readFileSync(file, 'utf8').replace('get pods', 'get nods'));
    expect(lab.person(['journal', 'verify', file, '--key', key]).code).toBe(1);
    expect(lab.agent(`node '${script}' '${file}' '${key}'`).code).toBe(1);
  });
});

describe('passports', () => {
  const issue = (...args: string[]) => {
    const run = lab.person([
      'passport',
      'issue',
      'claude-code',
      '--mandate',
      'scale the demo',
      ...args,
    ]);
    expect(run.stderr).not.toContain('error');
    return run.stdout.trim() as string;
  };
  const idOf = (token: string) => token.split('_')[1]!;
  const SCALE = 'kubectl --context kind-demo scale deploy/a --replicas=2';

  it('limits the agent, and says who answers for it', () => {
    open();
    const env = { HAWKEYE_PASSPORT: issue('--tools', 'kubectl', '--effects', 'read', 'write') };
    expect(lab.agent(SCALE, { env }).code).toBe(0);
    expect(lab.journal().find((e: Lab) => e.detail?.passport)).toMatchObject({
      agent: 'claude-code',
      detail: { passport: idOf(env.HAWKEYE_PASSPORT), mandate: 'scale the demo' },
    });
    const refused = lab.agent('kubectl --context kind-demo delete pod a', { env });
    expect(refusal(refused.stderr).next).toContain(`passport ${idOf(env.HAWKEYE_PASSPORT)}`);
    expect(lab.agent('aws lambda update-function-code --function-name a', { env }).code).toBe(77);
  });

  it('cannot be dropped, replaced or invented by the session', () => {
    open();
    const env = { HAWKEYE_PASSPORT: issue('--effects', 'read') };
    expect(lab.agent(SCALE, { env }).code).toBe(77);
    expect(lab.agent(SCALE).code).toBe(77);
    expect(lab.agent(SCALE, { env: { HAWKEYE_PASSPORT: issue() } }).code).toBe(77);
    const fake = `${env.HAWKEYE_PASSPORT.slice(0, -4)}AAAA`;
    expect(lab.agent(SCALE, { env: { HAWKEYE_PASSPORT: fake, HAWKEYE_SESSION: 'new' } }).code).toBe(
      77,
    );
  });

  it('is delegated narrower only, and ends with the one above', () => {
    open();
    const env = { HAWKEYE_PASSPORT: issue('--tools', 'kubectl', '--effects', 'read', 'write') };
    const delegate = (...args: string[]) =>
      lab.person(['passport', 'delegate', 'helper', '--mandate', 'part of it', ...args], {
        env: { ...lab.agentEnv, ...env },
      });
    expect(delegate('--tools', 'kubectl', 'aws', '--effects', 'read').code).toBe(1);
    expect(delegate('--tools', 'kubectl').code).toBe(1);
    const child = delegate(
      '--tools',
      'kubectl',
      '--effects',
      'read',
      'write',
      '--hours',
      '100',
    ).stdout.trim();
    const sub = { env: { HAWKEYE_PASSPORT: child, HAWKEYE_SESSION: 'sub' } };
    expect(lab.agent(SCALE, sub).code).toBe(0);
    expect(lab.journal().at(-1).agent).toBe('helper');

    // An agent cannot give itself one, nor revoke.
    const inside = { env: { ...lab.agentEnv, ...env } };
    expect(lab.person(['passport', 'issue', 'x', '--mandate', 'y'], inside).code).toBe(1);
    expect(lab.person(['passport', 'revoke', idOf(child)], inside).code).toBe(1);

    lab.person(['passport', 'revoke', idOf(env.HAWKEYE_PASSPORT)]);
    const after = lab.agent(SCALE, sub);
    expect(after.code).toBe(77);
    expect(after.stderr).toContain('was revoked by');
    expect(lab.agent('kubectl get pods', sub).code).toBe(0);
    expect(delegate('--tools', 'kubectl', '--effects', 'read').code).toBe(1);
  });

  it('holds in the hook too: MCP tools, revocation and budget', async () => {
    open(null);
    const token = issue('--tools', 'mcp__github__*', '--budget', '1');
    const env = { HAWKEYE_PASSPORT: token };
    const mcp = (name: string) => lab.hook(name, {}, { env }).reason;
    expect(mcp('mcp__github__get_file')).not.toContain('passport');
    expect(mcp('mcp__mail__send')).toContain('does not include mcp__mail__send');
    expect(lab.hook('Bash', { command: 'ls' }, { env }).decision).toBe('allow');

    const { GuardStore } = await import('@mklamine/hawkeye-core/protection');
    const { chargePassport } = await import('../governor/passports.js');
    const store = new GuardStore(lab.env.HAWKEYE_HOME);
    chargePassport(store, idOf(token), 1.2);
    store.close();
    // Without the variable: the session is known.
    const over = lab.hook('Bash', { command: 'ls' });
    expect(over.decision).toBe('deny');
    expect(over.reason).toContain('spent its $1 budget');
    expect(lab.hook('Read', { file_path: 'a.txt' }).decision).toBe('allow');
  });
});
