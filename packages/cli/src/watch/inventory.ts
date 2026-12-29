/** What agents and programs can use on this machine, compared with the day a person accepted it. */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';

/** Name of the thing, then what must not change silently. Never a secret. */
export type Inventory = Record<string, Record<string, string>>;

const run = (file: string, args: string[], failed: (reason: string) => void): string => {
  try {
    return execFileSync(file, args, {
      encoding: 'utf8',
      timeout: 10_000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (error) {
    const { code, status } = error as NodeJS.ErrnoException & { status?: number };
    failed(code === 'ENOENT' ? `${file} is not installed` : `${file} failed (${status ?? code})`);
    return '';
  }
};
export const digest = (file: string): string => {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16);
  } catch {
    return 'unreadable';
  }
};

function files(paths: string[]): Record<string, string> {
  return Object.fromEntries(paths.filter((p) => existsSync(p)).map((p) => [p, digest(p)]));
}

export function folder(path: string): string[] {
  try {
    return readdirSync(path).map((name) => join(path, name));
  } catch {
    return [];
  }
}

export const SHELL_FILES = [
  '.zshrc',
  '.zprofile',
  '.zshenv',
  '.bashrc',
  '.bash_profile',
  '.profile',
];

/** Folders where a file is enough to start a program at login. */
export const startupFolders = (home: string): string[] =>
  platform() === 'darwin'
    ? [join(home, 'Library/LaunchAgents'), '/Library/LaunchAgents', '/Library/LaunchDaemons']
    : [join(home, '.config/systemd/user'), join(home, '.config/autostart')];

function mcpServers(home: string, project: string, problems: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const file of [
    join(home, '.claude.json'),
    join(project, '.mcp.json'),
    join(home, '.cursor', 'mcp.json'),
    join(project, '.cursor', 'mcp.json'),
    join(home, 'Library/Application Support/Claude/claude_desktop_config.json'),
  ])
    try {
      const { mcpServers = {} } = JSON.parse(readFileSync(file, 'utf8')) as {
        mcpServers?: Record<string, { command?: string; args?: string[]; url?: string }>;
      };
      for (const [name, server] of Object.entries(mcpServers))
        // Arguments can hold a token: their hash is enough to see a change.
        out[`${name} (${file})`] =
          `${server.url ? new URL(server.url).host : (server.command ?? '?')} ${createHash('sha256')
            .update(JSON.stringify([server.args, server.url]))
            .digest('hex')
            .slice(0, 8)}`;
    } catch {
      if (existsSync(file)) problems.push(`MCP servers: ${file} is not valid JSON`);
    }
  return out;
}

const BASELINE = 'inventory:baseline';

/** The state a person accepted as normal, or null. */
export function acceptedInventory(store: GuardStore): Inventory | null {
  const saved = store.unseal(BASELINE);
  return saved ? (JSON.parse(saved) as Inventory) : null;
}

const ACCEPTED = 'inventory:accepted';

/** Who called this state normal, and when. An older reference does not say. */
export function inventoryReference(store: GuardStore): { by: string; at: string } | null {
  return JSON.parse(store.get(ACCEPTED) ?? 'null') as { by: string; at: string } | null;
}

export function acceptInventory(store: GuardStore, now: Inventory, by: string): void {
  const before = acceptedInventory(store);
  const changes = before ? compareInventory(before, now).length : 0;
  store.seal(BASELINE, JSON.stringify(now));
  store.set(ACCEPTED, JSON.stringify({ by, at: new Date().toISOString() }));
  store.append({
    kind: 'policy',
    actor: by,
    tool: 'inventory',
    reason: `Inventory accepted, ${changes} changes`,
  });
}

/** `problems` receives what could not be read: an empty list and a failure are not the same. */
export function takeInventory(
  project: string,
  home = homedir(),
  problems: string[] = [],
): Inventory {
  const failed =
    (section: string) =>
    (reason: string): void =>
      void problems.push(`${section}: ${reason}`);
  const ports: Record<string, string> = {};
  for (const line of run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], failed('Listening ports'))
    .split('\n')
    .slice(1)) {
    const [command = '', , , , , , , , address = ''] = line.trim().split(/\s+/);
    // Ports above 49152 are picked at random by the system: they would change every day.
    const port = Number(address.split(':').pop());
    if (address && port < 49152) ports[`${command} ${address}`] = 'listening';
  }
  const containers: Record<string, string> = {};
  for (const line of run(
    'docker',
    ['ps', '--format', '{{.Names}}\t{{.Image}}'],
    failed('Containers'),
  ).split('\n')) {
    const [name, image] = line.split('\t');
    if (name && image) containers[name] = image;
  }
  const packages: Record<string, string> = {};
  const root = run('npm', ['root', '-g'], failed('Global packages')).trim();
  for (const path of root ? folder(root) : []) {
    for (const item of path.includes('/@') ? folder(path) : [path])
      try {
        const { name, version } = JSON.parse(readFileSync(join(item, 'package.json'), 'utf8')) as {
          name: string;
          version: string;
        };
        packages[name] = version;
      } catch {
        // Not a package.
      }
  }
  const credentials: Record<string, string> = {};
  for (const path of [
    ...folder(join(home, '.ssh')).filter((p) => /\/id_[^/.]+$/.test(p)),
    ...[
      '.aws/credentials',
      '.kube/config',
      '.npmrc',
      '.netrc',
      '.docker/config.json',
      '.git-credentials',
      '.pypirc',
    ].map((f) => join(home, f)),
    join(home, '.config/gcloud/application_default_credentials.json'),
  ])
    if (existsSync(path)) credentials[path] = `mode ${(statSync(path).mode & 0o777).toString(8)}`;
  return {
    'Listening ports': ports,
    Containers: containers,
    'MCP servers': mcpServers(home, project, problems),
    'Agent settings': files([
      join(home, '.claude/settings.json'),
      join(project, '.claude/settings.json'),
      join(project, '.claude/settings.local.json'),
      join(home, '.codex/config.toml'),
      join(home, '.codex/hooks.json'),
      join(project, '.codex/hooks.json'),
    ]),
    'Started at login': files(startupFolders(home).flatMap(folder)),
    'Shell startup': files(SHELL_FILES.map((f) => join(home, f))),
    'Global packages': packages,
    Credentials: credentials,
  };
}

export interface Change {
  section: string;
  name: string;
  kind: 'new' | 'changed' | 'gone';
  before?: string;
  after?: string;
}

export function compareInventory(before: Inventory, after: Inventory): Change[] {
  const out: Change[] = [];
  for (const section of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[section] ?? {};
    const b = after[section] ?? {};
    for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!Object.hasOwn(a, name)) out.push({ section, name, kind: 'new', after: b[name]! });
      else if (!Object.hasOwn(b, name)) out.push({ section, name, kind: 'gone', before: a[name]! });
      else if (a[name] !== b[name])
        out.push({ section, name, kind: 'changed', before: a[name]!, after: b[name]! });
    }
  }
  return out;
}
