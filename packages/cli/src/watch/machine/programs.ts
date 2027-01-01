/**
 * Which programs run here, who made them, and which ones have the signs of malicious software.
 *
 * This is not an antivirus: there is no list of known malware, and macOS already has one (XProtect).
 * It looks at what a person can check and understand: is the maker identified, does the program sit
 * in an ordinary place, does it start by itself, does it talk outside, does it lie about its name.
 */

import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { homedir, platform, userInfo } from 'node:os';
import { join } from 'node:path';
import type { Process } from './sources.js';
import { run } from './sources.js';
import { isTemporary, SHELLS, type Signal, type Step } from './signals.js';
import { folder, startupFolders } from '../inventory.js';
import { CLI_ENTRY } from '../../guard.js';

/**
 * `none`: no identified maker. `unread`: nobody could look, which proves nothing and weighs as much,
 * or a program would only have to refuse to be read. `unknown`: this system does not say.
 */
export type Maker = 'system' | 'apple' | 'identified' | 'none' | 'unread' | 'unknown';
export type Place =
  | 'system'
  | 'applications'
  | 'tools'
  | 'temporary'
  | 'downloads'
  | 'shared'
  | 'hidden'
  | 'elsewhere';

export type Verdict = 'suspicious' | 'look' | 'unsigned' | 'fine';

export interface Program {
  path: string;
  name: string;
  maker: Maker;
  /** Name in the certificate. */
  by: string | null;
  place: Place;
  startsAlone: boolean;
  outside: boolean;
  /** Path it shows instead of its own. */
  shown: string | null;
  /** What macOS lets it do: record the screen, read the keyboard. `null`: could not be read. */
  rights: string[] | null;
  running: Pick<Process, 'pid' | 'started'> | null;
}

export interface Judged extends Program {
  verdict: Verdict;
  reasons: string[];
}

const SYSTEM = /^\/(System|bin|sbin|usr\/(bin|sbin|libexec|lib)|Library\/Apple)\//;
/** Folders with a dot that developers fill with their tools. */
const TOOLS =
  /^\.(nvm|cargo|rustup|bun|deno|volta|asdf|pyenv|rbenv|sdkman|local|npm|npm-global|pnpm|yarn|vscode|vscode-server|cursor|windsurf|docker|claude|codex|gemini|ollama|cache|gradle|m2|mise|nix-profile|orbstack|colima|hawkeye|krew|platformio)$/;

export function placeOf(path: string, home = homedir()): Place {
  if (SYSTEM.test(path)) return 'system';
  if (isTemporary(path) || /^(\/private)?\/var\/folders\//.test(path)) return 'temporary';
  if (path.startsWith('/Users/Shared/')) return 'shared';
  if (path.startsWith(`${home}/`)) {
    const parts = path.slice(home.length + 1).split('/');
    if (parts[0] === 'Downloads') return 'downloads';
    if (parts[0] === 'Applications') return 'applications';
    if (parts.includes('node_modules') || TOOLS.test(parts[0]!)) return 'tools';
    if (parts[0] === 'Library' && /^(Developer|pnpm)$/.test(parts[1] ?? '')) return 'tools';
    // A project keeps its tools in such a folder too: only the first level hides something.
    if (parts[0]!.startsWith('.') || (parts[0] === 'Library' && parts.some((p) => /^\./.test(p))))
      return 'hidden';
    return 'elsewhere';
  }
  if (/^\/(Applications|Library)\//.test(path)) return 'applications';
  if (/^\/(opt|usr\/local|nix|snap|home\/linuxbrew)\//.test(path)) return 'tools';
  return 'elsewhere';
}

/** Names that people trust because they belong to the system. */
const APPLE_NAMES =
  /^(com\.apple\..*|Finder|Dock|launchd|kernel_task|WindowServer|loginwindow|SystemUIServer|softwareupdated?|mds|mdworker(_shared)?|cfprefsd|trustd|securityd|coreaudiod|sshd|cron|System Settings|System Preferences|Keychain Access|Safari)$/i;

const PLACES: Partial<Record<Place, string>> = {
  temporary: 'It sits in a temporary folder.',
  downloads: 'It runs from Downloads, without being installed.',
  shared: 'It sits in a folder shared by every account, where programs do not belong.',
  hidden: 'It sits in a hidden folder.',
};

export function judge(program: Program): Judged {
  const { maker, name, shown, startsAlone, outside, rights } = program;
  const reasons: string[] = [];
  const place = PLACES[program.place];
  const claims =
    (APPLE_NAMES.test(name) && maker !== 'system' && maker !== 'apple' && maker !== 'unknown') ||
    false;
  if (claims)
    reasons.push(
      `It is called ${name}, like a part of macOS, and ${maker === 'unread' ? 'nothing shows that Apple made it' : 'Apple did not make it'}.`,
    );
  // An application of an identified maker can rename its helpers.
  const lies =
    shown !== null && SYSTEM.test(shown) && program.place !== 'system' && maker !== 'apple';
  if (lies) reasons.push(`It shows itself as ${shown}, which is not its real place.`);
  const nobody = maker === 'none' || maker === 'unread';
  if (maker === 'none')
    reasons.push('Its maker is not identified: nobody signed it with a verified name.');
  if (maker === 'unread')
    reasons.push(
      'Its maker could not be checked: this account may not read the file, or macOS did not answer.',
    );
  if (place && (nobody || maker === 'unknown')) reasons.push(place);
  if (startsAlone && nobody) reasons.push('It starts by itself.');
  if (outside && nobody) reasons.push('It is connected to other machines now.');
  if (rights && rights.length > 0) reasons.push(`macOS lets it ${rights.join(' and ')}.`);
  const active = startsAlone || outside || Boolean(rights?.length);
  const verdict: Verdict =
    claims || lies || (nobody && place && active)
      ? 'suspicious'
      : (nobody && (place || rights?.length || (startsAlone && program.place !== 'tools'))) ||
          (maker === 'unknown' && place && active)
        ? 'look'
        : nobody
          ? 'unsigned'
          : 'fine';
  return { ...program, verdict, reasons };
}

export const programSignal = (program: Judged): Signal => ({
  rule: 'program',
  severity: 'high',
  key: program.path,
  instance: program.running ? `${program.running.pid} ${program.running.started}` : program.path,
  title: `${program.name} has several signs of malicious software`,
  why: program.reasons.join(' '),
  normal:
    'A tool that you or a colleague built is not signed either. Do you know this name and this place?',
  facts: {
    program: program.path,
    maker: program.by ?? (program.maker === 'unread' ? 'could not be checked' : 'not identified'),
    ...(program.shown ? { 'shows itself as': program.shown } : {}),
  },
  steps: programSteps(program),
  process: program.running ? { ...program.running, path: program.path } : null,
});

export function programSteps({ path, running }: Program): Step[] {
  return [
    { text: 'If you installed it yourself on purpose, say “I know this”.' },
    ...(running ? [{ text: 'If not, use Pause: it stops, and nothing is deleted.' }] : []),
    {
      text: 'See the file in the Finder. Do not open it.',
      command: `open -R '${path.replace(/'/g, `'\\''`)}'`,
    },
    {
      text: 'Ask somebody you trust, or a scanner such as Malwarebytes, before you delete anything. If it ran for a while, change your important passwords from another device.',
    },
  ];
}

// ── Who made it ──

interface Identity {
  maker: Maker;
  by: string | null;
}
const identities = new Map<string, Identity>();

/** Whether the signature meets the requirement. `null`: `codesign` gave no answer. */
const signedBy = (requirement: string, path: string): Promise<boolean | null> =>
  run(
    '/usr/bin/codesign',
    ['--verify', '--ignore-resources', `-R=${requirement}`, path],
    20_000,
  ).then(
    () => true,
    (error: { code?: unknown }) => (typeof error.code === 'number' ? false : null),
  );

/** The certificate chain is verified: a certificate that only calls itself Apple does not pass. */
export async function identify(path: string): Promise<Identity> {
  if (SYSTEM.test(path)) return { maker: 'system', by: null };
  // The file that is asking the question right now.
  if (path === CLI_ENTRY) return { maker: 'identified', by: 'Hawkeye' };
  if (platform() !== 'darwin') return { maker: 'unknown', by: null };
  let key: string;
  try {
    const { size, mtimeMs, ctimeMs, ino } = statSync(path);
    key = `${path} ${size} ${mtimeMs} ${ctimeMs} ${ino}`;
  } catch {
    return { maker: 'unknown', by: null };
  }
  const before = identities.get(key);
  if (before) return before;
  // `codesign` gives the same error for a file it may not read and for one that nobody signed.
  const unread: Identity = { maker: 'unread', by: null };
  try {
    accessSync(path, constants.R_OK);
  } catch {
    return unread;
  }
  let found: Identity = { maker: 'none', by: null };
  const apple = await signedBy('anchor apple', path);
  const known = apple === false ? await signedBy('anchor apple generic', path) : apple;
  if (known === null) return unread;
  if (apple) found = { maker: 'apple', by: 'Apple' };
  else if (known) {
    const { execFile } = await import('node:child_process');
    // `codesign -d` writes on the error output even when it works.
    const text = await new Promise<string>((done) =>
      execFile(
        '/usr/bin/codesign',
        ['-dv', '--verbose=2', path],
        { timeout: 20_000 },
        (_e, _o, err) => done(String(err)),
      ),
    );
    const authority = /^Authority=(?:[^:\n]+: )?(.+?)(?: \(\w{10}\))?$/m.exec(text)?.[1] ?? null;
    found = { maker: 'identified', by: authority };
  }
  if (identities.size > 5000) identities.clear();
  identities.set(key, found);
  return found;
}

// ── What starts by itself ──

/** Program of a launch item. For `sh script`, the script: the shell itself is never the news. */
export function startedBy(job: { Program?: unknown; ProgramArguments?: unknown }): string | null {
  const args = Array.isArray(job.ProgramArguments)
    ? job.ProgramArguments.filter((a): a is string => typeof a === 'string')
    : [];
  const first = typeof job.Program === 'string' ? job.Program : args[0];
  if (!first) return null;
  const name = first.replace(/^.*\//, '');
  if (SHELLS.has(name) || /^(env|node|python[\d.]*|perl|ruby|osascript)$/.test(name))
    return args.slice(1).find((a) => a.startsWith('/') && existsSync(a)) ?? first;
  return first;
}

export async function startupPrograms(home = homedir()): Promise<Set<string>> {
  const out = new Set<string>();
  if (platform() !== 'darwin') return out;
  for (const file of startupFolders(home)
    .flatMap(folder)
    .filter((f) => f.endsWith('.plist')))
    try {
      const job = JSON.parse(
        await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file]),
      ) as object;
      const path = startedBy(job);
      if (path) out.add(path);
    } catch {
      // Not readable, or holds a value that JSON does not have: its hash is still watched.
    }
  return out;
}

// ── What macOS lets it do ──

const RIGHTS: Record<string, string> = {
  kTCCServiceScreenCapture: 'record the screen',
  kTCCServiceListenEvent: 'read what you type',
  kTCCServiceAccessibility: 'control the other applications',
  kTCCServiceSystemPolicyAllFiles: 'read every file',
};
export const RIGHTS_FILE = '/Library/Application Support/com.apple.TCC/TCC.db';

/** By identifier or path of the program. `null` when macOS refuses, which is the normal case. */
export async function grantedRights(file = RIGHTS_FILE): Promise<Map<string, string[]> | null> {
  if (platform() !== 'darwin') return null;
  try {
    const rows = JSON.parse(
      (await run('/usr/bin/sqlite3', [
        '-readonly',
        '-json',
        file,
        `SELECT client, service FROM access WHERE auth_value = 2 AND service IN (${Object.keys(
          RIGHTS,
        )
          .map((s) => `'${s}'`)
          .join(',')})`,
      ])) || '[]',
    ) as { client: string; service: string }[];
    const out = new Map<string, string[]>();
    for (const { client, service } of rows)
      out.set(client, [...(out.get(client) ?? []), RIGHTS[service]!]);
    return out;
  } catch {
    return null;
  }
}

const bundleOf = (path: string): string | null => /^(.+?\.app)\//.exec(path)?.[1] ?? null;
const bundleIds = new Map<string, string | null>();
async function bundleId(app: string): Promise<string | null> {
  if (!bundleIds.has(app))
    bundleIds.set(
      app,
      await run('/usr/libexec/PlistBuddy', [
        '-c',
        'Print CFBundleIdentifier',
        join(app, 'Contents/Info.plist'),
      ]).then(
        (text) => text.trim(),
        () => null,
      ),
    );
  return bundleIds.get(app)!;
}

export interface ProgramCheck {
  programs: Judged[];
  /** Whether macOS showed its list of rights. */
  rights: boolean;
}

/** Every program that runs or starts by itself, once each. Reads files, runs none of them. */
export async function checkPrograms(
  list: Process[],
  outside: Set<string>,
  home = homedir(),
): Promise<ProgramCheck> {
  const alone = await startupPrograms(home);
  const rights = await grantedRights();
  const byPath = new Map<string, Process | null>();
  for (const path of alone) byPath.set(path, null);
  for (const process of list)
    if (process.path.startsWith('/') && !byPath.get(process.path))
      byPath.set(process.path, process);
  const work = [...byPath].filter(([path, process]) => !SYSTEM.test(path) || process?.shown);
  const programs: Judged[] = [];
  const next = async (): Promise<void> => {
    for (let item = work.pop(); item; item = work.pop()) {
      const [path, process] = item;
      const { maker, by } = await identify(path);
      const app = bundleOf(path);
      const id = rights && app ? await bundleId(app) : null;
      programs.push(
        judge({
          path,
          name: process?.name ?? path.replace(/^.*\//, ''),
          maker,
          by,
          place: placeOf(path, home),
          startsAlone: alone.has(path),
          outside: outside.has(path),
          shown: process?.shown ?? null,
          rights: rights ? (rights.get(path) ?? (id ? rights.get(id) : undefined) ?? []) : null,
          running: process ? { pid: process.pid, started: process.started } : null,
        }),
      );
    }
  };
  await Promise.all([next(), next(), next(), next()]);
  return {
    programs: programs.sort((a, b) => a.path.localeCompare(b.path)),
    rights: rights !== null,
  };
}

// ── Who uses the agents ──

export const AGENTS = /^(claude|codex|gemini|cursor-agent|aider|opencode|goose)(\.exe)?$/;
/** Said by the person who started it: this agent never asks. */
const NEVER_ASKS =
  /--(dangerously-skip-permissions|dangerously-bypass-approvals-and-sandbox|yolo)\b|bypassPermissions/;
const INSTALLS =
  /\b(npm|pnpm|yarn|bun)(-cli\.js)?\b.*\s(install|i|ci|add|rebuild)\b|\bpip3?\s+install\b|\bpostinstall\b/;

export interface AgentUse {
  name: string;
  pid: number;
  started: string;
  /** From the agent up to the application a person opened. */
  chain: string[];
  neverAsks: boolean;
  /** Its folder has a working Hawkeye hook. `null`: the folder could not be read. */
  checked: boolean | null;
  verdict: Verdict;
  reasons: string[];
}

export interface Ancestor {
  name: string;
  path: string;
  maker: Maker;
  /** Reading its arguments showed that it installs packages. */
  installs: boolean;
}

export function judgeAgent(
  use: Pick<AgentUse, 'name' | 'neverAsks' | 'checked'>,
  ancestors: Ancestor[],
): { verdict: Verdict; reasons: string[] } {
  const reasons: string[] = [];
  const installer = ancestors.find((a) => a.installs);
  const strange = ancestors.find((a) => {
    const place = placeOf(a.path);
    return (
      (a.maker === 'none' || a.maker === 'unread') &&
      ['temporary', 'downloads', 'shared', 'hidden'].includes(place)
    );
  });
  if (installer)
    reasons.push(
      `The installation of a package started it (${installer.name}). A package has no reason to use your agent: known attacks did this to search for passwords.`,
    );
  if (strange)
    reasons.push(
      `${strange.name}, a program without an identified maker in an unusual place, started it: ${strange.path}.`,
    );
  if (ancestors.length === 0)
    reasons.push('What started it is gone, so nobody can say who asked for it.');
  if (use.neverAsks) reasons.push('It was started without any question to you before it acts.');
  if (use.checked === false) reasons.push('Hawkeye does not check it in this folder.');
  return {
    verdict:
      installer || strange
        ? 'suspicious'
        : ancestors.length === 0 && use.neverAsks
          ? 'look'
          : 'fine',
    reasons,
  };
}

const argumentsOf = async (pids: number[]): Promise<Map<number, string>> => {
  if (pids.length === 0) return new Map();
  const text = await run('ps', ['-ww', '-o', 'pid=,args=', '-p', pids.join(',')]).catch(
    (error: { stdout?: string }) => error.stdout ?? '',
  );
  return new Map(
    [...text.matchAll(/^\s*(\d+)\s+(.*)$/gm)].map((m) => [Number(m[1]), m[2]!] as const),
  );
};

/** Folder where a process works, for those of this account. */
async function foldersOf(pids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (pids.length === 0) return out;
  const text = await run('lsof', ['-a', '-p', pids.join(','), '-d', 'cwd', '-Fpn']).catch(
    (error: { stdout?: string }) => error.stdout ?? '',
  );
  let pid = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n/')) out.set(pid, line.slice(1));
  }
  return out;
}

/** Arguments are read for two words only, and never kept: a prompt can hold anything. */
export async function agentUses(
  list: Process[],
  isChecked: (folder: string) => boolean,
): Promise<AgentUse[]> {
  const byPid = new Map(list.map((p) => [p.pid, p]));
  const mine = userInfo().username;
  const isAgent = (p: Process): boolean => p.user === mine && AGENTS.test(p.name);
  const above = (process: Process): Process[] => {
    const out: Process[] = [];
    for (let p = byPid.get(process.ppid); p && p.pid > 1 && out.length < 20; p = byPid.get(p.ppid))
      out.push(p);
    return out;
  };
  // An agent starts copies of itself: only the first one says who asked.
  const agents = list.filter((p) => isAgent(p) && !above(p).some(isAgent));
  const chains = new Map(agents.map((a) => [a.pid, above(a)]));
  const args = await argumentsOf([
    ...new Set(agents.flatMap((a) => [a.pid, ...chains.get(a.pid)!.map((p) => p.pid)])),
  ]);
  const folders = await foldersOf(agents.map((a) => a.pid));
  return Promise.all(
    agents.map(async (agent) => {
      const chain = chains.get(agent.pid)!;
      const ancestors = await Promise.all(
        chain.map(async (p) => ({
          name: p.name,
          path: p.path,
          maker: (await identify(p.path)).maker,
          installs: INSTALLS.test(args.get(p.pid) ?? ''),
        })),
      );
      const place = folders.get(agent.pid);
      const use = {
        name: agent.name.replace(/\.exe$/, ''),
        neverAsks: NEVER_ASKS.test(args.get(agent.pid) ?? ''),
        checked: place === undefined ? null : isChecked(place),
      };
      return {
        ...use,
        pid: agent.pid,
        started: agent.started,
        chain: chain.map((p) => p.name),
        ...judgeAgent(use, ancestors),
      };
    }),
  );
}

export const agentSignal = (use: AgentUse, path: string): Signal => ({
  rule: 'agent-launch',
  severity: use.neverAsks ? 'critical' : 'high',
  key: `${use.name}<${use.chain.join('<')}`.slice(0, 300),
  instance: `${use.pid} ${use.started}`,
  title: `${use.name} was started in an unusual way`,
  why: use.reasons.join(' '),
  normal: 'A tool that you installed can start an agent for you. Do you recognise the names above?',
  facts: { agent: path, 'started by': use.chain.join(', then ') || 'a program that ended' },
  steps: [
    { text: 'If you did not ask for it, use Pause, then read what it did in Activity.' },
    {
      text: 'If a package installation started it, change the passwords and keys stored on this machine.',
    },
  ],
  process: { pid: use.pid, started: use.started, path },
});

// ── What the system already does ──

export interface SystemGuard {
  id: string;
  label: string;
  /** `null`: the system did not answer. */
  on: boolean | null;
  detail: string;
}

/** Protections of macOS, read and never changed. */
export async function systemGuards(): Promise<SystemGuard[] | null> {
  if (platform() !== 'darwin') return null;
  const ask = (file: string, args: string[]): Promise<string | null> =>
    run(file, args).catch(() => null);
  const [gatekeeper, integrity, disk, xprotect, firewall] = await Promise.all([
    ask('/usr/sbin/spctl', ['--status']),
    ask('/usr/bin/csrutil', ['status']),
    ask('/usr/bin/fdesetup', ['status']),
    ask('/usr/libexec/PlistBuddy', [
      '-c',
      'Print CFBundleShortVersionString',
      '/Library/Apple/System/Library/CoreServices/XProtect.bundle/Contents/Info.plist',
    ]),
    ask('/usr/libexec/ApplicationFirewall/socketfilterfw', ['--getglobalstate']),
  ]);
  const is = (text: string | null, on: RegExp): boolean | null =>
    text === null ? null : on.test(text);
  return [
    {
      id: 'xprotect',
      label: 'XProtect',
      on: xprotect === null ? null : true,
      detail: `The antivirus of macOS: it blocks malware that Apple knows${xprotect ? `. Version ${xprotect.trim()} of its list` : ''}.`,
    },
    {
      id: 'gatekeeper',
      label: 'Gatekeeper',
      on: is(gatekeeper, /enabled/),
      detail: 'Checks who made an application the first time you open it.',
    },
    {
      id: 'integrity',
      label: 'System integrity',
      on: is(integrity, /status: enabled/),
      detail: 'Stops programs, even an administrator, from changing macOS itself.',
    },
    {
      id: 'disk',
      label: 'FileVault',
      on: is(disk, /is On/),
      detail: 'Encrypts the disk: a stolen computer does not give its files.',
    },
    {
      id: 'firewall',
      label: 'Firewall',
      on: is(firewall, /enabled|State = [12]/),
      detail: 'Refuses connections from outside. Off by default in macOS.',
    },
  ];
}
