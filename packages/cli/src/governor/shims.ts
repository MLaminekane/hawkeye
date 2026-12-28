/**
 * Small programs named `kubectl`, `terraform`… placed first in the PATH of the agents. Each one
 * gives its arguments to the governor, which runs the real tool or refuses.
 *
 * They only see tools started by their name. A program that calls the cloud itself, or that names
 * the real file, does not go through them: that is the work of the hook and of cloud permissions.
 */

import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { GOVERNED_TOOLS } from '@mklamine/hawkeye-core/governor';
import { hawkeyeHome } from '@mklamine/hawkeye-core/protection';
import { CLI_ENTRY } from '../guard.js';
import { getStableNodePath } from '../hook-config.js';

const MARK = '# Hawkeye governor';

/** `git`, `docker` and the SQL clients are called all the time: they are opt-in. */
export const DEFAULT_TOOLS = ['kubectl', 'terraform', 'tofu', 'aws', 'gcloud', 'az', 'helm'];

export const shimDirectory = (home = hawkeyeHome()): string => join(home, 'shims');

const quote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;

function script(tool: string): string {
  // If Node or Hawkeye is missing, `exec` fails and the real tool is not started.
  return `#!/bin/sh
${MARK}: decides before the real ${tool} runs. Remove with \`hawkeye governor shims remove\`.
exec ${quote(getStableNodePath())} ${quote(CLI_ENTRY)} shim ${tool} -- "$@"
`;
}

const isShim = (file: string): boolean => {
  try {
    return statSync(file).size < 4096 && readFileSync(file, 'utf8').includes(MARK);
  } catch {
    return false;
  }
};

export function installShims(tools: string[] = DEFAULT_TOOLS, home = hawkeyeHome()): string[] {
  const unknown = tools.filter((t) => !GOVERNED_TOOLS.includes(t));
  if (unknown.length > 0)
    throw new Error(`Unknown: ${unknown.join(', ')}. Possible: ${GOVERNED_TOOLS.join(', ')}`);
  const directory = shimDirectory(home);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const tool of tools) {
    const file = join(directory, tool);
    writeFileSync(file, script(tool), { mode: 0o755 });
    chmodSync(file, 0o755);
  }
  return tools;
}

export function removeShims(home = hawkeyeHome()): string[] {
  const removed = installedShims(home);
  for (const tool of removed) rmSync(join(shimDirectory(home), tool));
  return removed;
}

export function installedShims(home = hawkeyeHome()): string[] {
  const directory = shimDirectory(home);
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter((name) => isShim(join(directory, name)));
}

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/** The program that would run without Hawkeye. */
export function realBinary(tool: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const own = real(shimDirectory());
  for (const directory of (env.PATH ?? '').split(delimiter)) {
    if (!directory || !isAbsolute(directory) || real(directory) === own) continue;
    const file = join(directory, tool);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile() && !isShim(file)) return file;
    } catch {
      // Not here.
    }
  }
  return null;
}

/** PATH with the shims in front, once. */
export function governedPath(path = process.env.PATH ?? '', home = hawkeyeHome()): string {
  const directory = shimDirectory(home);
  return [directory, ...path.split(delimiter).filter((d) => d !== directory)].join(delimiter);
}
