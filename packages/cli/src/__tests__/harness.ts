/**
 * Runs the built CLI (`dist/index.js`) in a throwaway home and project, as an agent would.
 * Dangerous commands used by the tests are only described to the hook, never executed.
 */

import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const CLI = join(import.meta.dirname, '..', '..', 'dist', 'index.js');

export interface HookReply {
  code: number | null;
  decision: 'allow' | 'ask' | 'deny';
  reason: string;
  out: Record<string, never> & {
    continue?: boolean;
    hookSpecificOutput?: {
      permissionDecision?: 'ask' | 'deny';
      permissionDecisionReason?: string;
      additionalContext?: string;
      decision?: { behavior: string };
    };
  };
  stderr: string;
}

export interface Sandbox {
  root: string;
  home: string;
  project: string;
  env: NodeJS.ProcessEnv;
  config(value: unknown): void;
  cli(args: string[], input?: string): { code: number | null; stdout: string; stderr: string };
  /** Same as `cli`, without blocking: the test can act as a server meanwhile. */
  start(
    args: string[],
    input?: string,
  ): Promise<{ code: number | null; stdout: string; stderr: string }>;
  hook(
    event: string,
    data: Record<string, unknown>,
    options?: { source?: string; env?: NodeJS.ProcessEnv },
  ): HookReply;
  bash(command: string, options?: Record<string, unknown>): HookReply;
  remove(): void;
}

export function sandbox(): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hawkeye-e2e-')));
  const home = join(root, 'home');
  const project = join(root, 'project');
  mkdirSync(join(home, '.hawkeye'), { recursive: true });
  mkdirSync(join(project, '.hawkeye'), { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    HAWKEYE_HOME: join(home, '.hawkeye'),
    HAWKEYE_ORG_POLICY: join(root, 'organisation.json'),
    HAWKEYE_OSV: 'off',
    CLAUDE_PROJECT_DIR: project,
    NO_COLOR: '1',
  };
  // The tests may themselves run inside an agent.
  for (const name of ['NODE_OPTIONS', 'CLAUDECODE', 'CODEX_SANDBOX', 'CODEX_THREAD_ID'])
    delete env[name];

  const cli: Sandbox['cli'] = (args, input = '') => {
    const run = spawnSync(process.execPath, [CLI, ...args], {
      cwd: project,
      env,
      input,
      encoding: 'utf8',
    });
    return { code: run.status, stdout: run.stdout, stderr: run.stderr };
  };

  const hook: Sandbox['hook'] = (event, data, options = {}) => {
    const run = spawnSync(
      process.execPath,
      [CLI, 'hook-handler', '--source', options.source ?? 'claude', '--event', event],
      {
        cwd: project,
        env: { ...env, ...options.env },
        input: JSON.stringify({
          session_id: 'session-1',
          cwd: project,
          permission_mode: 'default',
          hook_event_name: event,
          ...data,
        }),
        encoding: 'utf8',
      },
    );
    const out = (run.stdout ? JSON.parse(run.stdout) : {}) as HookReply['out'];
    const answer = out.hookSpecificOutput;
    return {
      code: run.status,
      decision: run.status === 2 ? 'deny' : (answer?.permissionDecision ?? 'allow'),
      reason: answer?.permissionDecisionReason ?? run.stderr,
      out,
      stderr: run.stderr,
    };
  };

  return {
    root,
    home,
    project,
    env,
    config: (value) =>
      writeFileSync(join(project, '.hawkeye', 'config.json'), JSON.stringify(value)),
    cli,
    start: (args, input = '') =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [CLI, ...args], { cwd: project, env });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => (stdout += chunk));
        child.stderr.on('data', (chunk) => (stderr += chunk));
        child.on('error', reject);
        child.on('close', (code) => resolve({ code, stdout, stderr }));
        child.stdin.end(input);
      }),
    hook,
    bash: (command, data = {}) =>
      hook('PreToolUse', { tool_name: 'Bash', tool_input: { command }, ...data }),
    // A delivery started by a hook can still be writing.
    remove: () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
  };
}
