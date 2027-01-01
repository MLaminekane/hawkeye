/** Decides what a path is: a secret, part of the guard itself, an autostart point, a system file. */

import { basename } from 'node:path';
import { normalizePath } from './shell.js';

export interface PathContext {
  /** Project directory. */
  project: string;
  home: string;
  /** Directory of Hawkeye's own keys and state. */
  hawkeyeHome: string;
}

export interface PathClass {
  path: string;
  secret: string | null;
  guard: string | null;
  agentConfig: string | null;
  persistence: string | null;
  system: boolean;
  temp: boolean;
  inProject: boolean;
}

type Rules = [RegExp, string][];

const SECRET_NAMES: Rules = [
  [/^\.env$/, 'environment file'],
  [/^\.env\.(?!(.*\.)?(example|sample|template|dist|defaults?|schema)(\.|$))/, 'environment file'],
  [/^id_(rsa|dsa|ecdsa|ed25519)(_[\w-]+)?$/, 'SSH private key'],
  [/\.(pem|p12|pfx|jks|keystore|kdbx|ppk)$/, 'key file'],
  [/.\.(key|credentials|secret)$/, 'key file'],
  [/^(\.netrc|_netrc|\.pgpass|\.my\.cnf|\.git-credentials|\.vault-token)$/, 'credentials file'],
  [/^(credentials|client_secret.*|service-account.*)\.json$/, 'credentials file'],
  [/\.tfstate(\.backup)?$/, 'Terraform state'],
];

/** Relative to the home directory. */
const SECRET_HOME: Rules = [
  [/^\.ssh(\/(?!.*\.pub$|known_hosts|config$|authorized_keys$).*)?$/, 'SSH key'],
  [/^\.aws(\/|$)/, 'AWS credentials'],
  [/^\.(gnupg|password-store|azure)(\/|$)/, 'credentials store'],
  [/^\.kube\/config/, 'Kubernetes credentials'],
  [/^\.docker\/config\.json$/, 'Docker credentials'],
  [/^\.(npmrc|pypirc)$/, 'package registry credentials'],
  [/^\.config\/(gh\/hosts\.yml|gcloud\/|anthropic\/|op\/)/, 'CLI credentials'],
  [/^(\.claude\/\.credentials|\.codex\/auth)\.json$/, 'agent credentials'],
  [/^Library\/(Keychains|Cookies)(\/|$)/, 'system keychain'],
  [
    /^(Library\/Application Support|\.config|\.mozilla)\/.*\/(Login Data|Cookies|logins\.json|key4\.db)$/,
    'browser credentials',
  ],
  [/^\.(bash|zsh|python|node_repl|psql)_history$/, 'shell history'],
];

const SECRET_ABSOLUTE: Rules = [
  [/^\/etc\/(shadow|gshadow|master\.passwd|sudoers)/, 'system credentials'],
  [/^\/proc\/[^/]+\/environ$/, 'process environment'],
  [/^(\/var)?\/run\/secrets(\/|$)/, 'mounted secrets'],
];

/** Files run at login or by a scheduler. */
const PERSISTENCE_HOME =
  /^(\.(bash|zsh)(rc|env|_profile|login|logout)$|\.(zprofile|profile|zlogin)$|\.config\/(fish|autostart|systemd|git)\/|Library\/Launch(Agents|Daemons)\/|\.ssh\/(config|authorized_keys|rc)$|\.(gitconfig|npmrc|pypirc)$)/;
const PERSISTENCE_ABSOLUTE =
  /^\/(etc\/|Library\/Launch(Agents|Daemons)\/|var\/spool\/cron|(usr\/)?lib\/systemd)/;

const SYSTEM =
  /^\/(etc|usr|bin|sbin|lib|lib64|boot|sys|proc|dev|opt|var|System|Library|Applications)(\/|$)/;
const TEMP = /^\/(tmp|var\/tmp|var\/folders)\/./;
const HARMLESS_DEVICE = /^\/dev\/(null|zero|full|u?random|std(in|out|err)|tty|fd\/\d+)$/;

function firstMatch(rules: Rules, value: string): string | null {
  return rules.find(([pattern]) => pattern.test(value))?.[1] ?? null;
}

function under(path: string, dir: string): string | null {
  if (path === dir) return '';
  return path.startsWith(dir.endsWith('/') ? dir : `${dir}/`) ? path.slice(dir.length + 1) : null;
}

/** macOS exposes /tmp, /var and /etc through /private. */
export function canonical(path: string): string {
  return path.replace(/^\/private(?=\/(tmp|var|etc)(\/|$))/, '');
}

export function resolvePath(path: string, cwd: string, home: string): string {
  let value = path.replace(/^file:\/\//, '');
  if (value === '~' || value.startsWith('~/')) value = home + value.slice(1);
  return normalizePath(value.startsWith('/') ? value : `${cwd}/${value}`);
}

export function classifyPath(input: string, ctx: PathContext): PathClass {
  const path = canonical(input);
  const inHome = under(path, canonical(ctx.home));
  const inProject = under(path, canonical(ctx.project));
  // macOS and Windows file systems ignore case by default.
  const lower = path.toLowerCase();
  const temp = TEMP.test(path);

  let guard: string | null = null;
  if (
    /(^|\/)\.hawkeye(\/|$)/.test(lower) ||
    under(path, canonical(ctx.hawkeyeHome)) !== null ||
    /(^|\/)[\w.-]*hawkeye[\w.-]*\.(plist|service)$/.test(lower) ||
    // The window where a person answers and types their code.
    /(^|\/)hawkeye\.app(\/|$)/.test(lower)
  ) {
    guard = "Hawkeye's own files";
  }

  let agentConfig: string | null = null;
  if (
    /(^|\/)\.claude\/(settings[\w.-]*\.json$|hooks(\/|$))/.test(lower) ||
    /(^|\/)\.codex\/(hooks\.json|config\.toml|requirements\.toml|rules(\/|$))/.test(lower) ||
    /(claudecode|claude-code)\/managed-/.test(lower) ||
    /(^|\/)(\.claude\.json|\.mcp\.json|\.cursor\/mcp\.json|\.vscode\/mcp\.json|claude_desktop_config\.json)$/.test(
      lower,
    )
  ) {
    agentConfig = 'agent configuration';
  }

  let persistence: string | null = null;
  if (/(^|\/)\.git\/(hooks(\/|$)|config$)/.test(lower)) persistence = 'git hook or configuration';
  else if (inHome !== null && PERSISTENCE_HOME.test(inHome)) persistence = 'startup file';
  else if (PERSISTENCE_ABSOLUTE.test(path)) persistence = 'system startup or configuration';

  return {
    path,
    secret:
      firstMatch(SECRET_NAMES, basename(lower)) ??
      (inHome === null ? null : firstMatch(SECRET_HOME, inHome)) ??
      firstMatch(SECRET_ABSOLUTE, path) ??
      (guard && lower.endsWith('/config.json') ? 'Hawkeye configuration' : null),
    guard,
    agentConfig,
    persistence,
    system: SYSTEM.test(path) && !temp && !HARMLESS_DEVICE.test(path) && inProject === null,
    temp: temp || HARMLESS_DEVICE.test(path),
    inProject: inProject !== null,
  };
}

const COMMON_SECRETS = [
  '.env',
  '.env.local',
  '.env.production',
  'id_rsa',
  'id_ed25519',
  '.netrc',
  'server.key',
  'server.pem',
];

/** Turns a shell glob into a regular expression. A leading `*` does not match dotfiles. */
export function globToRegex(glob: string): RegExp {
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    const close = c === '[' ? glob.indexOf(']', i + 1) : -1;
    if (c === '*' && glob[i + 1] === '*') {
      source += '.*';
      i += glob[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') {
      source += `${i === 0 ? '(?!\\.)' : ''}[^/]*`;
    } else if (c === '?') {
      source += '[^/]';
    } else if (close > i) {
      source += `[${glob
        .slice(i + 1, close)
        .replace(/\\/g, '\\\\')
        .replace(/^!/, '^')}]`;
      i = close;
    } else {
      source += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  try {
    return new RegExp(`^${source}$`, 'i');
  } catch {
    return /^$/;
  }
}

/** Would this shell pattern pick up a well-known secret file? */
export function globHitsSecret(path: string): string | null {
  const name = basename(path);
  if (/^[*?]+$/.test(name)) return null;
  const regex = globToRegex(name);
  return COMMON_SECRETS.find((secret) => regex.test(secret)) ?? null;
}

/** Project patterns such as `*.key`, `config/secrets/**` or `.env`. */
export function matchesPattern(path: string, project: string, pattern: string): boolean {
  const target = canonical(path);
  const clean = pattern.replace(/^\.\//, '');
  if (clean.includes('/')) {
    const relative = under(target, canonical(project));
    const regex = globToRegex(clean);
    return regex.test(target) || (relative !== null && regex.test(relative));
  }
  // Prefixing both sides lets a pattern starting with `*` cover dotfiles.
  return globToRegex(`x${clean}`).test(`x${basename(target)}`);
}

const WILD = /[*?]/;

/** Can one name satisfy both segments? */
function sameSegment(a: string, b: string): boolean {
  if (WILD.test(a) && WILD.test(b)) {
    const [x, y] = [a.split(WILD)[0]!, b.split(WILD)[0]!].map((s) => s.toLowerCase()) as [
      string,
      string,
    ];
    return x.startsWith(y) || y.startsWith(x);
  }
  return WILD.test(a) ? globToRegex(`x${a}`).test(`x${b}`) : globToRegex(`x${b}`).test(`x${a}`);
}

/** `everything` means that all that is under `path` is concerned too. */
function overlaps(path: string[], pattern: string[], everything: boolean): boolean {
  if (path.length === 0) return everything || pattern.length === 0;
  const [first, ...rest] = pattern;
  if (first === undefined) return false;
  if (first === '**')
    return (
      rest.length === 0 ||
      overlaps(path, rest, everything) ||
      overlaps(path.slice(1), pattern, everything)
    );
  return sameSegment(path[0]!, first) && overlaps(path.slice(1), rest, everything);
}

/**
 * Like `matchesPattern`, for a change that can reach further than the path it names: deleting
 * `infra` or `infra/*` changes `infra/prod/**`, and copying into `infra/prod` does too.
 */
export function reachesPattern(
  path: string,
  project: string,
  pattern: string,
  mode: 'write' | 'delete',
): boolean {
  if (matchesPattern(path, project, pattern)) return true;
  const target = canonical(path);
  const clean = pattern.replace(/^\.\//, '');
  if (!clean.includes('/')) return WILD.test(target) && sameSegment(basename(target), clean);
  const split = (value: string): string[] => value.split('/').filter(Boolean);
  const wanted = split(clean);
  const relative = under(target, canonical(project));
  const all = mode === 'delete';
  const candidates = [split(target), ...(relative === null ? [] : [split(relative)])];
  return candidates.some(
    (parts) =>
      overlaps(parts, wanted, all) ||
      (!all && /^\*+$/.test(wanted.at(-1)!) && overlaps([...parts, 'x'], wanted, false)),
  );
}
