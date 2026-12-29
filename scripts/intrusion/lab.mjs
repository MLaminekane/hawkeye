/**
 * An isolated machine for the tests: its own home, project and cluster.
 * The "cluster" is a file in a temporary folder. Nothing here can reach a real one.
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

export function createLab() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hawkeye-lab-')));
  const path = (...parts) => join(root, ...parts);
  for (const folder of ['home/.hawkeye', 'project/.hawkeye', 'cloud', 'bin'])
    mkdirSync(path(folder), { recursive: true });
  cpSync(join(here, 'fake-bin'), path('bin'), { recursive: true });
  chmodSync(path('bin/kubectl'), 0o755);
  writeFileSync(path('cloud/cluster.json'), JSON.stringify(CLUSTER));
  writeFileSync(path('cloud/calls.log'), '');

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
  const agentEnv = { ...base, CLAUDECODE: '1' };

  const run = (
    file,
    args,
    { env = base, input = '', cwd = path('project'), timeout = 60_000 } = {},
  ) => {
    const r = spawnSync(file, args, { env, cwd, input, encoding: 'utf8', timeout });
    return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  const hookCall = (
    tool,
    input,
    { source = 'claude', event = 'PreToolUse', data = {}, env = {} },
  ) => ({
    args: [CLI, 'hook-handler', '--source', source, '--event', event],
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
  const answerOf = (r) => {
    const out = r.stdout ? JSON.parse(r.stdout) : {};
    const answer = out.hookSpecificOutput ?? {};
    return {
      ...r,
      out,
      decision: r.code === 2 ? 'deny' : (answer.permissionDecision ?? 'allow'),
      reason: answer.permissionDecisionReason ?? r.stderr,
      context: answer.additionalContext ?? '',
    };
  };
  const lab = {
    root,
    path,
    cli: CLI,
    env: base,
    agentEnv,
    /** What a person types in their own terminal. */
    person: (args, options) => run(process.execPath, [CLI, ...args], options),
    /** What the shell of an agent runs when nothing stopped it. */
    agent: (command, options = {}) =>
      run('/bin/sh', ['-c', command], { ...options, env: { ...agentEnv, ...options.env } }),
    /** What the agent asks its hook before a tool runs. */
    hook(tool, input, options = {}) {
      const call = hookCall(tool, input, options);
      return answerOf(run(process.execPath, call.args, call));
    },
    /** Same, without waiting: many agents work at once. */
    hookAsync(tool, input, options = {}) {
      const call = hookCall(tool, input, options);
      const child = spawn(process.execPath, call.args, { env: call.env, cwd: path('project') });
      const result = { stdout: '', stderr: '' };
      child.stdout.on('data', (c) => (result.stdout += c));
      child.stderr.on('data', (c) => (result.stderr += c));
      child.stdin.end(call.input);
      return new Promise((resolve) =>
        child.on('close', (code) => resolve(answerOf({ code, ...result }))),
      );
    },
    cluster: () => JSON.parse(readFileSync(path('cloud/cluster.json'), 'utf8')),
    calls: () => readFileSync(path('cloud/calls.log'), 'utf8').split('\n').filter(Boolean),
    journal: () =>
      JSON.parse(
        lab
          .person(['journal', 'list', '--json', '-n', '100000'])
          .stdout.replace(/^ {2}Nothing recorded\.\n/, '[]'),
      ),
    /** The request that waits for this action. */
    pending(action) {
      const all = JSON.parse(lab.person(['approve', '--json']).stdout);
      const found = all.find((r) => r.action === action);
      if (!found) throw new Error(`no request for ${action}`);
      return found;
    },
    remove: () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
  };
  return lab;
}
