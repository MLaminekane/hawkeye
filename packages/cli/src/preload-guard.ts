/**
 * Loaded with `node --import` into the programs started by `hawkeye record`.
 *
 * Refuses commands and file changes the policy blocks, before they run. It covers Node programs
 * only, and a program can still start a binary that is not Node: this is a safety net for agents
 * without hooks, not a sandbox.
 */

import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { homedir } from 'node:os';
import { estimateCostBreakdown, loadLlmCostRegistry } from '@mklamine/hawkeye-core';
import {
  evaluate,
  hawkeyeHome,
  redact,
  type ProtectionPolicy,
} from '@mklamine/hawkeye-core/protection';

type AnyFunction = (this: unknown, ...args: unknown[]) => unknown;

const settings = JSON.parse(process.env.HAWKEYE_RECORD_POLICY ?? 'null') as {
  project: string;
  policy: ProtectionPolicy;
} | null;

/** Reason to refuse, or null. Nobody can answer a question here, so `ask` is only reported. */
function refusal(tool: string, input: Record<string, unknown>): string | null {
  const { project, policy } = settings!;
  const result = evaluate(
    { tool, input },
    { project, cwd: process.cwd(), home: homedir(), hawkeyeHome: hawkeyeHome(), policy },
  );
  if (result.decision === 'allow') return null;
  const blocked = result.decision === 'deny';
  try {
    process.send?.({
      type: 'hawkeye:guard',
      blocked,
      kind: tool === 'Bash' ? 'command' : tool === 'Write' ? 'file_write' : 'api_call',
      rule: result.signals[0]?.id ?? 'policy',
      detail: redact(String(input.command ?? input.file_path ?? input.url)).slice(0, 500),
      reason: result.reason,
    });
  } catch {
    // The recorder is gone. The decision does not depend on it.
  }
  return blocked ? `Hawkeye blocked this action: ${result.reason}` : null;
}

const registry = loadLlmCostRegistry();

/** Same prices as everywhere else, the custom registry included. */
export function costOf(
  model: string,
  input: number,
  output: number,
  cacheCreate: number,
  cacheRead: number,
): number {
  return estimateCostBreakdown({
    model,
    inputTokens: input,
    outputTokens: output,
    cacheCreationInputTokens: cacheCreate,
    cacheReadInputTokens: cacheRead,
    registry,
  }).totalUsd;
}

/** Used by the fetch and http patches of the generated preload. */
export function networkRefusal(url: string): string | null {
  return settings ? refusal('WebFetch', { url }) : null;
}

const quote = (word: string): string =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;

function patch(target: object, name: string, wrap: (original: AnyFunction) => AnyFunction): void {
  const record = target as Record<string, unknown>;
  const original = record[name];
  if (typeof original !== 'function') return;
  const wrapped = wrap(original as AnyFunction);
  // `exec` and others carry a promisified version under a symbol: it would skip the check.
  Object.defineProperty(wrapped, 'name', { value: name });
  record[name] = wrapped;
}

// A refused command is replaced by one that prints the reason and fails, so every calling style
// (callback, promise, event, exception) sees an ordinary failure.
const REFUSE = 'console.error(process.argv[1]);process.exit(126)';
const refusedArgs = (reason: string): string[] => ['-e', REFUSE, reason];

function guardCommands(): void {
  for (const name of ['exec', 'execSync'])
    patch(
      childProcess,
      name,
      (original) =>
        function (command, ...rest) {
          const reason = refusal('Bash', { command: String(command) });
          const shown = reason
            ? [process.execPath, ...refusedArgs(reason)].map(quote).join(' ')
            : command;
          return original.call(this, shown, ...rest);
        },
    );
  for (const name of ['execFile', 'execFileSync', 'spawn', 'spawnSync'])
    patch(
      childProcess,
      name,
      (original) =>
        function (file, ...rest) {
          const args = Array.isArray(rest[0]) ? (rest[0] as unknown[]).map(String) : [];
          const options = rest.find(
            (r): r is { shell?: unknown } =>
              typeof r === 'object' && r !== null && !Array.isArray(r),
          );
          const command = options?.shell
            ? [String(file), ...args].join(' ')
            : [String(file), ...args].map(quote).join(' ');
          const reason = refusal('Bash', { command });
          if (!reason) return original.call(this, file, ...rest);
          const others = Array.isArray(rest[0]) ? rest.slice(1) : rest;
          const safe = others.map((r) =>
            typeof r === 'object' && r !== null ? { ...r, shell: false } : r,
          );
          return original.call(this, process.execPath, refusedArgs(reason), ...safe);
        },
    );
}

/** Function name to the positions of the paths it changes. */
const WRITERS: Record<string, number[]> = {
  writeFile: [0],
  appendFile: [0],
  truncate: [0],
  unlink: [0],
  rm: [0],
  rmdir: [0],
  rename: [0, 1],
  copyFile: [1],
  cp: [1],
  symlink: [1],
  chmod: [0],
};

function pathOf(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value instanceof URL) return value.pathname;
  return Buffer.isBuffer(value) ? value.toString() : null;
}

function writeRefusal(name: string, args: unknown[]): Error | null {
  for (const position of WRITERS[name]!) {
    const path = pathOf(args[position]);
    if (path === null) continue;
    const recursive =
      (name === 'rm' || name === 'rmdir') &&
      Boolean((args[1] as { recursive?: boolean })?.recursive);
    const reason = recursive
      ? refusal('Bash', { command: `rm -rf ${quote(path)}` })
      : refusal('Write', { file_path: path });
    if (reason) return Object.assign(new Error(reason), { code: 'EACCES', path });
  }
  return null;
}

function guardFiles(): void {
  for (const name of Object.keys(WRITERS)) {
    patch(
      fs,
      `${name}Sync`,
      (original) =>
        function (...args) {
          const error = writeRefusal(name, args);
          if (error) throw error;
          return original.apply(this, args);
        },
    );
    patch(
      fs,
      name,
      (original) =>
        function (...args) {
          const error = writeRefusal(name, args);
          const done = args.at(-1);
          if (!error) return original.apply(this, args);
          if (typeof done !== 'function') throw error;
          process.nextTick(done as () => void, error);
          return undefined;
        },
    );
    patch(
      fs.promises,
      name,
      (original) =>
        async function (...args) {
          const error = writeRefusal(name, args);
          if (error) throw error;
          return original.apply(this, args);
        },
    );
  }
  patch(
    fs,
    'createWriteStream',
    (original) =>
      function (...args) {
        const path = pathOf(args[0]);
        const reason = path === null ? null : refusal('Write', { file_path: path });
        if (reason) throw new Error(reason);
        return original.apply(this, args);
      },
  );
}

if (settings) {
  guardCommands();
  guardFiles();
  // Programs that use `import { spawn } from 'node:child_process'` see the guarded versions too.
  syncBuiltinESMExports();
}
