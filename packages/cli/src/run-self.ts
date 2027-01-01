import { execFile } from 'node:child_process';
import { constants, setPriority } from 'node:os';
import { CLI_ENTRY } from './guard.js';

/** Runs one of our own commands in another process: reading an application takes seconds. */
export function runSelf<T>(
  args: string[],
  cwd: string,
  home: string,
  /** Nobody waits for the answer: the work of the person goes first. It ends with this signal. */
  quiet?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [CLI_ENTRY, ...args],
      {
        cwd,
        env: { ...process.env, HAWKEYE_HOME: home, NO_COLOR: '1' },
        maxBuffer: 256 * 1024 * 1024,
        timeout: 5 * 60_000,
        signal: quiet,
      },
      (error, stdout, stderr) => {
        // Exit code 1 also means "something changed": only the text tells them apart.
        try {
          resolve(JSON.parse(stdout) as T);
        } catch {
          reject(new Error(stderr.trim() || error?.message || 'No answer'));
        }
      },
    );
    if (quiet && child.pid)
      try {
        setPriority(child.pid, constants.priority.PRIORITY_LOW);
      } catch {
        // It has already ended, or the system refuses: it only goes faster.
      }
  });
}
