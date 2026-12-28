/**
 * Rules for the sandbox of macOS. The kernel applies them to the agent and to everything it starts,
 * compiled programs included, for as long as they run. Nobody can lift them from inside.
 *
 * `sandbox-exec` is deprecated by Apple and still works. `checkSandbox` proves it before each run.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const SANDBOX = '/usr/bin/sandbox-exec';

export interface ProfileInput {
  project: string;
  hawkeyeHome: string;
  /** Socket of the broker, the one file of Hawkeye the agent may call. */
  socket: string;
  /** Temporary folder of this run. Sockets elsewhere belong to programs that are not contained. */
  temp: string;
  write: string[];
  secrets: string[];
  home?: string;
}

/** Credentials. Relative to the home folder. */
const SECRETS = [
  '.ssh',
  '.aws',
  '.azure',
  '.gnupg',
  '.kube',
  '.password-store',
  '.docker/config.json',
  '.config/gcloud',
  '.config/gh',
  '.config/op',
  '.config/anthropic',
  '.config/sops',
  '.git-credentials',
  '.netrc',
  '.pgpass',
  '.my.cnf',
  '.pypirc',
  '.vault-token',
  '.terraform.d/credentials.tfrc.json',
  '.bash_history',
  '.zsh_history',
  '.psql_history',
  'Library/Cookies',
  'Library/Messages',
  'Library/Mail',
  'Library/Safari',
  'Library/Application Support/Google/Chrome',
  'Library/Application Support/BraveSoftware',
  'Library/Application Support/Firefox',
  'Library/Application Support/Microsoft Edge',
  'Library/Application Support/Arc',
];

/** What agents and package managers need to write. None of it is started by something else. */
const CACHES = [
  '.npm',
  '.cache',
  '.claude',
  '.codex',
  '.local/state',
  'Library/pnpm/store',
  'Library/Caches/pnpm',
  'Library/Caches/pip',
  'Library/Caches/Yarn',
  'Library/Caches/node-gyp',
  'Library/Caches/typescript',
  'Library/Caches/ms-playwright',
  'Library/Caches/claude-cli-nodejs',
];

/** Inside the places above, but run later by a session that is not contained. */
const RUN_LATER_HOME = [
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.claude/hooks',
  '.claude/plugins',
  '.claude/skills',
  '.claude/agents',
  '.claude/commands',
  '.codex/config.toml',
  '.codex/hooks.json',
];
const RUN_LATER_PROJECT = [
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.claude/hooks',
  '.git/hooks',
  '.hawkeye/config.json',
  '.hawkeye/policies.yml',
];

/** The kernel compares real paths, and a missing file has no real path yet. */
export function realPath(path: string): string {
  const full = resolve(path);
  try {
    return realpathSync(full);
  } catch {
    return dirname(full) === full ? full : join(realPath(dirname(full)), basename(full));
  }
}

const text = (path: string): string => {
  if (/["\\\n]/.test(path)) throw new Error(`This path cannot be protected: ${path}`);
  return `"${path}"`;
};
const subpaths = (paths: string[]): string => paths.map((p) => `\n  (subpath ${text(p)})`).join('');
const under = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

const expand = (path: string, home: string): string =>
  path.startsWith('~/') ? join(home, path.slice(2)) : path;

export function secretPaths(input: ProfileInput): string[] {
  const home = input.home ?? homedir();
  const npmrc = join(home, '.npmrc');
  return [
    ...SECRETS.map((s) => join(home, s)),
    // npm stops when it cannot read this file, so it is only hidden when it holds a token.
    ...(existsSync(npmrc) && /_auth|_password/i.test(readFileSync(npmrc, 'utf8')) ? [npmrc] : []),
    ...input.secrets.map((s) => expand(s, home)),
  ].map(realPath);
}

/** Temporary folders. The one of the user is left out: other programs keep their sockets there. */
const temporary = (temp: string): string[] => {
  const user = realPath(tmpdir());
  return [
    '/private/tmp',
    '/private/var/tmp',
    realPath(temp),
    // Compilers keep their cache next to it.
    ...(/^\/private\/var\/folders\/.*\/T$/.test(user) ? [join(dirname(user), 'C')] : []),
  ];
};

/** A folder that holds a protected file must not be renamed: the rule follows the path. */
function pinned(paths: string[], roots: string[]): string[] {
  const out = new Set<string>(roots);
  for (const path of paths)
    for (let dir = dirname(path); roots.some((r) => under(dir, r)); dir = dirname(dir))
      out.add(dir);
  return [...out];
}

/** Everything the agent can change. */
export function writableRoots(input: ProfileInput): string[] {
  const home = realPath(input.home ?? homedir());
  return [
    realPath(input.project),
    ...temporary(input.temp),
    ...CACHES.map((c) => realPath(join(home, c))),
    ...input.write.map((w) => realPath(expand(w, home))),
  ];
}

export function agentProfile(input: ProfileInput): string {
  const home = realPath(input.home ?? homedir());
  const project = realPath(input.project);
  if (project === home || under(home, project))
    throw new Error('Start from a project folder: here, the agent could change your whole account');
  const hawkeye = realPath(input.hawkeyeHome);
  const roots = writableRoots(input);
  const secrets = secretPaths(input);
  const later = [
    ...RUN_LATER_HOME.map((p) => realPath(join(home, p))),
    ...RUN_LATER_PROJECT.map((p) => realPath(join(project, p))),
  ];
  const own = [realPath(join(import.meta.dirname, '..')), realPath(process.execPath)];
  // The last rule that matches wins: what is forbidden comes after what is allowed.
  return `(version 1)
(allow default)

(deny file-write*)
(allow file-write* (subpath "/dev")${subpaths(roots)})
(deny file-write*${subpaths([...later, ...own])})
(deny file-read* file-write*${subpaths([...secrets, hawkeye])})
(allow file-read* (subpath ${text(join(hawkeye, 'shims'))}))
(allow file-read-metadata (literal ${text(hawkeye)}))
(deny file-write-unlink${pinned([...secrets, ...later, ...own, hawkeye], roots)
    .map((p) => `\n  (literal ${text(p)})`)
    .join('')})

(deny network-outbound)
(allow network-outbound (remote ip "localhost:*") (literal ${text(input.socket)})${subpaths([project, realPath(input.temp)])})
(deny network-outbound (regex #"^/private/(tmp|var/run)/com\\.apple\\.launchd\\.") (regex #"docker[^/]*\\.sock$"))
(deny network-inbound)
(allow network-inbound (local ip "localhost:*") (literal ${text(input.socket)})${subpaths([project, realPath(input.temp)])})

(deny appleevent-send)
(deny job-creation)
(deny lsopen)
(deny mach-priv-task-port)
(deny mach-lookup
  (global-name "com.apple.coreservices.launchservicesd")
  (global-name "com.apple.lsd.open")
  (global-name "com.apple.lsd.xpc"))
(deny signal)
(allow signal (target same-sandbox))
; The environment of other programs, and keys typed in the terminal of the person.
(deny process-info*)
(allow process-info* (target same-sandbox))
(allow process-info-codesignature)
(deny sysctl-read (sysctl-name-prefix "kern.procargs"))
(deny file-ioctl (ioctl-command TIOCSTI))
`;
}

/** For `kubectl` and `aws`, which run outside with their credentials and nobody else's. */
export function toolProfile(input: ProfileInput): string {
  const home = realPath(input.home ?? homedir());
  const at = (...paths: string[]): string[] => paths.map((p) => realPath(join(home, p)));
  // `kubectl` often asks the program of a cloud for its token.
  const own = at('.kube', '.aws', '.azure', '.config/gcloud');
  const hidden = secretPaths(input).filter((s) => !own.includes(s));
  return `(version 1)
(allow default)
(deny file-write*)
(allow file-write* (subpath "/dev")${subpaths([
    realPath(input.project),
    ...temporary(input.temp),
    ...at('.kube/cache', '.aws/cli/cache', '.aws/sso/cache', '.config/gcloud', '.azure'),
    ...input.write.map((w) => realPath(expand(w, home))),
  ])})
(deny file-read* file-write*${subpaths([...hidden, realPath(input.hawkeyeHome)])})
(deny appleevent-send)
(deny job-creation)
(deny lsopen)
`;
}

/** Refuses to start when the system does not really apply the rules. */
export function checkSandbox(profile: string, forbidden: string): void {
  const run = (...command: string[]): number | null =>
    spawnSync(SANDBOX, ['-p', profile, ...command], { stdio: 'ignore', timeout: 10_000 }).status;
  if (process.platform !== 'darwin' || !existsSync(SANDBOX))
    throw new Error('--contain only works on macOS in this version');
  if (run('/usr/bin/true') !== 0)
    throw new Error(
      'macOS refused the sandbox. It cannot start inside another one: is this terminal contained already?',
    );
  if (
    run('/bin/cat', forbidden) === 0 ||
    run('/usr/bin/nc', '-z', '-w', '1', '192.0.2.1', '443') === 0
  )
    throw new Error('macOS did not apply the sandbox: nothing was started');
}
