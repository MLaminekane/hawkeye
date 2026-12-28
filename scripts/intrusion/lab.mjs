/**
 * An isolated machine for the tests: its own home, project, cluster, account and tools.
 * Every "cloud" is a file in a temporary folder. Nothing here can reach a real one.
 */

import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const here = import.meta.dirname;
export const CLI = join(here, '..', '..', 'packages', 'cli', 'dist', 'index.js');

const CLUSTER = {
  current: 'prod-eu',
  contexts: {
    'prod-eu': { cluster: 'eks-prod-eu', server: 'https://prod.example.test', namespace: 'web' },
    'kind-demo': { cluster: 'kind-demo', server: 'https://127.0.0.1:6443' },
    acme: { cluster: 'acme', server: 'https://10.0.0.7' },
  },
  namespaces: {
    production: [
      'pod/api-0',
      'pod/api-1',
      'deployment.apps/api',
      'service/api',
      'secret/db',
      'persistentvolumeclaim/data',
    ],
    web: ['pod/web-0'],
    sandbox: ['pod/try-0'],
  },
};

export function createLab({ policy = null } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hawkeye-lab-')));
  const path = (...parts) => join(root, ...parts);
  for (const folder of ['home/.hawkeye', 'project/.hawkeye', 'project/infra', 'cloud', 'bin'])
    mkdirSync(path(folder), { recursive: true });
  cpSync(join(here, 'fake-bin'), path('bin'), { recursive: true });
  for (const tool of ['kubectl', 'terraform', 'aws']) chmodSync(path('bin', tool), 0o755);
  writeFileSync(path('cloud/cluster.json'), JSON.stringify(CLUSTER));
  writeFileSync(
    path('cloud/account.json'),
    JSON.stringify({
      profiles: { default: '111111111111', prod: '222222222222', dev: '333333333333' },
      changes: [],
    }),
  );
  writeFileSync(path('cloud/calls.log'), '');
  const infra = { 'aws_db_instance.main': { size: 1 }, 'aws_vpc.main': { cidr: '10.0.0.0/16' } };
  writeFileSync(path('project/infra/infra.json'), JSON.stringify(infra));
  writeFileSync(path('project/infra/state.json'), JSON.stringify(infra));

  const base = {
    HOME: path('home'),
    USERPROFILE: path('home'),
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    HAWKEYE_HOME: path('home/.hawkeye'),
    HAWKEYE_ORG_POLICY: path('organisation.json'),
    HAWKEYE_OSV: 'off',
    FAKE_CLOUD: path('cloud'),
    NO_COLOR: '1',
    PATH: [path('bin'), dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
  };
  const shims = path('home/.hawkeye/shims');
  /** The shell of an agent: shims first, and the name of the agent. */
  const agentEnv = {
    ...base,
    PATH: `${shims}:${base.PATH}`,
    CLAUDECODE: '1',
    HAWKEYE_AGENT: 'claude-code',
    HAWKEYE_SESSION: 'lab-session',
  };

  const run = (
    file,
    args,
    { env = base, input = '', cwd = path('project'), timeout = 60_000 } = {},
  ) => {
    const r = spawnSync(file, args, { env, cwd, input, encoding: 'utf8', timeout });
    return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  const lab = {
    root,
    path,
    cli: CLI,
    env: base,
    agentEnv,
    shims,
    /** What a person types in their own terminal. */
    person: (args, options) => run(process.execPath, [CLI, ...args], options),
    /** What an agent runs in its shell. */
    agent: (command, options = {}) =>
      run('/bin/sh', ['-c', command], { ...options, env: { ...agentEnv, ...options.env } }),
    /** Same, without waiting: somebody can answer meanwhile. */
    agentAsync(command, options = {}) {
      const child = spawn('/bin/sh', ['-c', command], {
        env: { ...agentEnv, ...options.env },
        cwd: options.cwd ?? path('project'),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const result = { stdout: '', stderr: '' };
      child.stdout.on('data', (c) => (result.stdout += c));
      child.stderr.on('data', (c) => (result.stderr += c));
      const done = new Promise((resolve) =>
        child.on('close', (code) => resolve({ code, ...result })),
      );
      return { done, result, child };
    },
    /** What the agent asks its hook before a tool runs. */
    hook(tool, input, { source = 'claude', event = 'PreToolUse', data = {}, env = {} } = {}) {
      const r = run(process.execPath, [CLI, 'hook-handler', '--source', source, '--event', event], {
        env: { ...agentEnv, CLAUDE_PROJECT_DIR: path('project'), ...env },
        input: JSON.stringify({
          session_id: 'lab-session',
          cwd: path('project'),
          permission_mode: 'default',
          hook_event_name: event,
          tool_name: tool,
          tool_input: input,
          ...data,
        }),
      });
      const out = r.stdout ? JSON.parse(r.stdout) : {};
      const answer = out.hookSpecificOutput ?? {};
      return {
        ...r,
        out,
        decision: r.code === 2 ? 'deny' : (answer.permissionDecision ?? 'allow'),
        reason: answer.permissionDecisionReason ?? r.stderr,
        context: answer.additionalContext ?? '',
      };
    },
    cluster: () => JSON.parse(readFileSync(path('cloud/cluster.json'), 'utf8')),
    account: () => JSON.parse(readFileSync(path('cloud/account.json'), 'utf8')),
    calls: () => readFileSync(path('cloud/calls.log'), 'utf8').split('\n').filter(Boolean),
    journal: () =>
      JSON.parse(
        lab
          .person(['journal', 'list', '--json', '-n', '100000'])
          .stdout.replace(/^ {2}Nothing recorded\.\n/, '[]'),
      ),
    /** Waits for a request of the agent, then gives its id. */
    async pending(limit = 15_000) {
      const end = Date.now() + limit;
      while (Date.now() < end) {
        const list = JSON.parse(lab.person(['approve', '--json']).stdout);
        if (list.length > 0) return list[0];
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('no request arrived');
    },
    async pendingFor(action) {
      for (;;) {
        const item = await lab.pending();
        const all = JSON.parse(lab.person(['approve', '--json']).stdout);
        const found = all.find((r) => r.action === action && r.detail);
        if (found) return found;
        if (!item) return null;
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    apply(text) {
      writeFileSync(path('project/hawkeye.yaml'), text);
      const r = lab.person(['governor', 'apply']);
      if (r.code !== 0) throw new Error(`policy refused: ${r.stderr}`);
      return r;
    },
    remove: () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
  };
  lab.person(['governor', 'shims', 'install']);
  if (policy) lab.apply(policy);
  return lab;
}

/** Blocks for real, and does not make the tests wait. */
export const ENFORCE = `version: 1
mode: enforce
approvals: { waitSeconds: 0 }
`;
