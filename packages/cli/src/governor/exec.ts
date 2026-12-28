/** Runs the real tools: to look before deciding, then for good. */

import { spawn, spawnSync } from 'node:child_process';
import { constants } from 'node:os';

export interface Captured {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Program and arguments, inside the sandbox of its own the broker chose for it. See `contain/`.
 */
function boxed(binary: string, args: string[]): [string, string[]] {
  const profile = process.env.HAWKEYE_TOOL_PROFILE;
  return profile ? ['/usr/bin/sandbox-exec', ['-f', profile, binary, ...args]] : [binary, args];
}

/** Runs a command that only reads, without a terminal, and gives its output. */
export function capture(
  binary: string,
  args: string[],
  options: { input?: Buffer | undefined; timeout?: number; env?: NodeJS.ProcessEnv } = {},
): Captured {
  const env: NodeJS.ProcessEnv = { ...process.env, ...options.env, AWS_PAGER: '' };
  // `kubectl diff` would start this program.
  delete env.KUBECTL_EXTERNAL_DIFF;
  const run = spawnSync(...boxed(binary, args), {
    env,
    encoding: 'utf8',
    timeout: options.timeout ?? 20_000,
    maxBuffer: 64 * 1024 * 1024,
    ...(options.input ? { input: options.input } : {}),
    stdio: [options.input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });
  return {
    ok: run.status === 0,
    code: run.status,
    stdout: run.stdout ?? '',
    stderr: run.stderr || (run.error ? run.error.message : ''),
  };
}

/** Runs the command the person or the policy accepted. Gives its exit code. */
export function perform(
  binary: string,
  args: string[],
  input?: Buffer,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(...boxed(binary, args), {
      env,
      stdio: [input ? 'pipe' : 'inherit', 'inherit', 'inherit'],
    });
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    // The terminal already sends Ctrl+C to both. Staying alive lets us record how it ended.
    const forward = (signal: NodeJS.Signals): void => {
      if (signal !== 'SIGINT' || !process.stdin.isTTY) child.kill(signal);
    };
    for (const signal of signals) process.on(signal, forward);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      for (const name of signals) process.off(name, forward);
      resolve(code ?? 128 + (signal ? constants.signals[signal] : 1));
    });
    if (input && child.stdin) {
      child.stdin.on('error', () => {
        // The tool stopped reading early. Its exit code says the rest.
      });
      child.stdin.end(input);
    }
  });
}
