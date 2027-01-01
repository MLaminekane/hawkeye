/**
 * What the system tells an ordinary user about itself. Each source says if it answered, and why not:
 * an empty list and a source that failed must never look the same.
 *
 * Read by sampling, without administrator rights. What lives between two readings is not seen.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readlinkSync } from 'node:fs';
import { homedir, networkInterfaces, platform, userInfo } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { digest, folder, SHELL_FILES, startupFolders } from '../inventory.js';

const execute = promisify(execFile);

export type SourceId = 'processes' | 'connections' | 'startup' | 'logins' | 'web' | 'apps' | 'code';
/** `limited`: it answers, and a part stays out of sight. `off`: nothing to read here. */
export type SourceState = 'ok' | 'limited' | 'off' | 'failed';

export interface Source {
  id: SourceId;
  state: SourceState;
  /** What it covers, what it does not, or why it failed. */
  detail: string;
}

export interface Process {
  pid: number;
  ppid: number;
  user: string;
  /** With the number, names one process for good: numbers are used again. */
  started: string;
  /** Name the system keeps, not the one the program shows. */
  name: string;
  /** Real file, when the system says it. Otherwise what the program shows. */
  path: string;
  /** Path the program shows, when it is not the real one. */
  shown?: string;
}

export interface Connection {
  /** `null` when the system does not say who holds it. */
  pid: number | null;
  local: { host: string; port: number };
  remote: { host: string; port: number } | null;
  state: string;
}

export interface Login {
  time: number;
  ok: boolean;
  user: string;
  from: string;
}

export interface Reading<T> {
  source: Source;
  /** `null` when nothing could be read. */
  data: T | null;
}

const reason = (error: unknown): string => {
  const { code, stderr, message } = error as NodeJS.ErrnoException & { stderr?: string };
  if (code === 'ENOENT') return 'this program is not installed';
  return (stderr || message || String(error)).trim().split('\n')[0]!.slice(0, 200);
};

export async function run(file: string, args: string[], timeout = 10_000): Promise<string> {
  const { stdout } = await execute(file, args, {
    encoding: 'utf8',
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    // Dates and states are read back: they must not follow the language of the person.
    env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
  });
  return stdout;
}

const failed = <T>(id: SourceId, what: string, error: unknown): Reading<T> => ({
  source: { id, state: 'failed', detail: `${what}: ${reason(error)}` },
  data: null,
});

// ── Processes ──

export function readProcesses(text: string): Process[] {
  const out: Process[] = [];
  for (const line of text.split('\n')) {
    const found =
      /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(.+?)\s*$/.exec(line);
    if (!found) continue;
    const [, pid, ppid, user, started, path] = found as unknown as string[];
    out.push({
      pid: Number(pid),
      ppid: Number(ppid),
      user: user!,
      started: started!.replace(/\s+/g, ' '),
      // A login shell is called `-zsh`.
      name: path!.replace(/^.*\//, '').replace(/^-/, ''),
      path: path!,
    });
  }
  return out;
}

/** `ps -o pid=,ucomm=`: a program chooses the path it shows, not this name. */
export const readNames = (text: string): Map<number, string> =>
  new Map(
    [...text.matchAll(/^\s*(\d+)\s+(\S.*?)\s*$/gm)].map((m) => [Number(m[1]), m[2]!] as const),
  );

/** `lsof -d txt -Fpn`: the first file of each process is the program itself. */
export function readPrograms(text: string): Map<number, string> {
  const out = new Map<number, string>();
  let pid = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n/') && !out.has(pid)) out.set(pid, line.slice(1));
  }
  return out;
}

export const instance = (process: Pick<Process, 'pid' | 'started'>): string =>
  `${process.pid} ${process.started}`;

/** Asked once for each process, and forgotten with it. */
const realPaths = new Map<string, string>();

async function findRealPaths(list: Process[]): Promise<void> {
  const alive = new Set(list.map(instance));
  for (const key of realPaths.keys()) if (!alive.has(key)) realPaths.delete(key);
  const mine = userInfo().username;
  const unknown = list.filter((p) => p.user === mine && !realPaths.has(instance(p)));
  if (unknown.length === 0) return;
  const found = await run('lsof', [
    '-nP',
    '-a',
    '-p',
    unknown.map((p) => p.pid).join(','),
    '-d',
    'txt',
    '-Fpn',
  ]).then(
    readPrograms,
    // Exit code 1: one of them ended meanwhile. What was printed is still true.
    (error: { stdout?: string }) => readPrograms(error.stdout ?? ''),
  );
  for (const process of unknown) realPaths.set(instance(process), found.get(process.pid) ?? '');
}

export async function processes(): Promise<Reading<Process[]>> {
  try {
    const linux = platform() === 'linux';
    const [text, names] = await Promise.all([
      run('ps', ['-axo', 'pid=,ppid=,user=,lstart=,comm=']),
      linux ? '' : run('ps', ['-axo', 'pid=,ucomm=']),
    ]);
    const list = readProcesses(text);
    if (list.length === 0) throw new Error('ps gave nothing that can be read');
    const kept = readNames(names);
    if (!linux) await findRealPaths(list);
    for (const process of list) {
      let real = '';
      if (linux)
        try {
          // `comm` stops after 15 letters and has no folder.
          real = readlinkSync(`/proc/${process.pid}/exe`);
        } catch {
          // Another user, or already gone.
        }
      else real = realPaths.get(instance(process)) ?? '';
      const name = kept.get(process.pid);
      // The kept name stops after 16 letters: the longer one is better when both agree.
      if (name && !process.name.startsWith(name)) process.name = name;
      if (!real || real === process.path) continue;
      if (process.path.startsWith('/')) process.shown = process.path;
      process.path = real;
    }
    return {
      source: {
        id: 'processes',
        state: 'ok',
        detail:
          'Every process of every user, by name, and the real file for those of this account. One that lives less than a reading is not seen.',
      },
      data: list,
    };
  } catch (error) {
    return failed('processes', 'ps', error);
  }
}

// ── Connections ──

const place = (text: string, separator: '.' | ':'): { host: string; port: number } | null => {
  const at = text.lastIndexOf(separator);
  const port = Number(text.slice(at + 1));
  if (at < 0 || !Number.isInteger(port)) return null;
  return {
    host: text
      .slice(0, at)
      .replace(/^\[|\]$/g, '')
      .replace(/%.*$/, ''),
    port,
  };
};

/** `netstat -anvW -p tcp` of macOS: the only list of every user that needs no right. */
export function readNetstat(text: string): Connection[] {
  const out: Connection[] = [];
  for (const line of text.split('\n')) {
    const found =
      /^tcp\S*\s+\d+\s+\d+\s+(\S+)\s+(\S+)\s+([A-Z_0-9]+)\s+(?:\d+\s+){4}(.*?):(\d+)\s+[0-9a-f]{5}\s/.exec(
        line,
      );
    const local = found && place(found[1]!, '.');
    if (!found || !local) continue;
    const pid = Number(found[5]);
    out.push({ pid: pid || null, local, remote: place(found[2]!, '.'), state: found[3]! });
  }
  return out;
}

const SS_STATES: Record<string, string> = { ESTAB: 'ESTABLISHED', 'SYN-RECV': 'SYN_RCVD' };

/** `ss -Htanp` of Linux. A socket shared by several processes gives one line for each. */
export function readSs(text: string): Connection[] {
  const out: Connection[] = [];
  for (const line of text.split('\n')) {
    const [state = '', , , here = '', there = '', ...rest] = line.trim().split(/\s+/);
    const local = place(here, ':');
    if (!local) continue;
    const pids = [...rest.join(' ').matchAll(/pid=(\d+)/g)].map((m) => Number(m[1]));
    for (const pid of pids.length > 0 ? new Set(pids) : [null])
      out.push({
        pid,
        local,
        remote: place(there, ':'),
        state: SS_STATES[state] ?? state.replace('-', '_'),
      });
  }
  return out;
}

/** `lsof -FpnT`: one line for each holder of a socket, also when another program opened it. */
export function readLsof(text: string): Connection[] {
  const out: Connection[] = [];
  let pid = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    if (line.startsWith('TST=') && out.length > 0) out.at(-1)!.state = line.slice(4);
    if (!line.startsWith('n')) continue;
    const [here = '', there] = line.slice(1).split('->');
    const local = place(here, ':');
    if (local)
      out.push({
        pid,
        local,
        remote: there ? place(there, ':') : null,
        state: there ? 'ESTABLISHED' : 'LISTEN',
      });
  }
  return out;
}

const same = (c: Connection): string =>
  [c.pid, c.local.host, c.local.port, c.remote?.host, c.remote?.port].join(' ');

export async function connections(): Promise<Reading<Connection[]>> {
  try {
    if (platform() === 'linux')
      return {
        source: {
          id: 'connections',
          state: 'limited',
          detail:
            'Every TCP connection. Without administrator rights, Linux does not say which program of another user holds it. UDP and content are not read.',
        },
        data: readSs(await run('ss', ['-Htanp'])),
      };
    if (platform() !== 'darwin')
      return {
        source: { id: 'connections', state: 'off', detail: 'Only macOS and Linux are supported.' },
        data: null,
      };
    const [everybody, mine] = await Promise.all([
      run('netstat', ['-anvW', '-p', 'tcp']).then(readNetstat, () => []),
      run('lsof', ['-nP', '-iTCP', '-FpnT']).then(readLsof),
    ]);
    // An idle machine still has connections: nothing at all means that the answer was not read.
    if (mine.length === 0 && everybody.length === 0) throw new Error('no connection could be read');
    const seen = new Set(mine.map(same));
    return {
      source: {
        id: 'connections',
        state: everybody.length > 0 ? 'ok' : 'limited',
        detail:
          everybody.length > 0
            ? 'Every TCP connection of every user, with its program. UDP, and what a connection carries, are not read.'
            : 'The TCP connections of this account, with their program. macOS does not show those of the system and other accounts to Hawkeye. UDP, and what a connection carries, are not read.',
      },
      data: [...mine, ...everybody.filter((c) => !seen.has(same(c)))],
    };
  } catch (error) {
    return failed('connections', platform() === 'linux' ? 'ss' : 'lsof', error);
  }
}

/** This machine itself: loopback, link-local, and its own addresses. */
export function localHosts(): (host: string) => boolean {
  const own = new Set(
    Object.values(networkInterfaces()).flatMap((list) => (list ?? []).map((a) => a.address)),
  );
  return (host) => {
    const plain = host.replace(/^::ffff:/i, '');
    return /^(127\.|169\.254\.|::1$|fe80:|\*$|0\.0\.0\.0$|::$|$)/i.test(plain) || own.has(plain);
  };
}

// ── What starts by itself ──

/** Hash of each file that can start something or let somebody in. */
export async function startup(home = homedir()): Promise<Reading<Record<string, string>>> {
  const out: Record<string, string> = {};
  const linux = platform() === 'linux';
  const paths = [
    ...startupFolders(home).flatMap(folder),
    ...(linux
      ? ['/etc/systemd/system', '/etc/cron.d', '/etc/cron.hourly', '/etc/cron.daily'].flatMap(
          folder,
        )
      : []),
    ...SHELL_FILES.map((name) => join(home, name)),
    join(home, '.ssh/authorized_keys'),
    join(home, '.ssh/config'),
    '/etc/ssh/sshd_config',
    '/etc/hosts',
    '/etc/crontab',
  ];
  for (const path of paths) if (existsSync(path)) out[path] = digest(path);
  try {
    const text = await run('crontab', ['-l']);
    out['crontab'] = createHash('sha256').update(text).digest('hex').slice(0, 16);
  } catch {
    // No scheduled task for this user.
  }
  const closed = Object.entries(out).filter(([, hash]) => hash === 'unreadable');
  return {
    source: {
      id: 'startup',
      state: 'limited',
      detail: `${Object.keys(out).length} files that start programs or let somebody in, by hash${closed.length > 0 ? `. ${closed.length} cannot be read: only their name is watched` : ''}. The tasks of root and other users need administrator rights.`,
    },
    data: out,
  };
}

// ── Logins from outside ──

export function readLogins(text: string, now = Date.now()): Login[] {
  const out: Login[] = [];
  for (const line of text.split('\n')) {
    let message = line;
    let time = now;
    if (line.startsWith('{'))
      try {
        const entry = JSON.parse(line) as { eventMessage?: string; timestamp?: string };
        message = entry.eventMessage ?? '';
        // `2026-12-28 10:00:00.000000+0100`: the zone needs a colon.
        time =
          Date.parse(
            (entry.timestamp ?? '').replace(' ', 'T').replace(/([+-]\d\d)(\d\d)$/, '$1:$2'),
          ) || now;
      } catch {
        continue;
      }
    const found =
      /^(?:error: )?(Failed|Accepted|PAM: [\w ]*?(?:error|failure))(?: \S+)? for (?:invalid user |illegal user )?(\S+) from ([0-9a-f.:]+)/i.exec(
        message,
      );
    if (found)
      out.push({ time, ok: /^accepted/i.test(found[1]!), user: found[2]!, from: found[3]! });
  }
  return out;
}

/** Whether macOS accepts SSH logins. `null` when it does not say. */
const remoteLogin = (): Promise<boolean | null> =>
  platform() === 'darwin'
    ? run('/bin/launchctl', ['print', 'system/com.openssh.sshd']).then(
        () => true,
        // 113: no such service is loaded.
        (error: { code?: unknown }) => (error.code === 113 ? false : null),
      )
    : Promise.resolve(null);

/** Slow on macOS, about a second: asked only when the machine accepts logins. */
export async function logins(minutes: number): Promise<Reading<Login[]>> {
  if ((await remoteLogin()) === false)
    return {
      source: {
        id: 'logins',
        state: 'off',
        detail: 'Remote Login is off: nobody can log in over SSH.',
      },
      data: [],
    };
  try {
    const text =
      platform() === 'darwin'
        ? await run(
            '/usr/bin/log',
            [
              'show',
              '--last',
              `${minutes}m`,
              '--style',
              'ndjson',
              '--predicate',
              'process BEGINSWITH "sshd" AND (eventMessage CONTAINS "Failed" OR eventMessage CONTAINS "Accepted" OR eventMessage CONTAINS "PAM:")',
            ],
            60_000,
          )
        : await run('journalctl', [
            '--quiet',
            '--output=cat',
            `--since=-${minutes}min`,
            '--identifier=sshd',
            '--identifier=sshd-session',
          ]);
    return {
      source: {
        id: 'logins',
        state: 'limited',
        detail:
          platform() === 'darwin' && userInfo().uid !== 0
            ? 'SSH logins, refused and accepted, when this account may read the system log (an administrator account can). Screen sharing and other services are not read.'
            : 'SSH logins, refused and accepted, when this account may read the system journal. Other services are not read.',
      },
      data: readLogins(text),
    };
  } catch (error) {
    return failed('logins', platform() === 'darwin' ? 'log show' : 'journalctl', error);
  }
}
