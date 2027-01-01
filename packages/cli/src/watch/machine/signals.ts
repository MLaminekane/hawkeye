/**
 * What looks like an attack in a reading of the machine. No input or output here.
 *
 * These are behaviours, not a list of known malware: a shell that talks to the network is strange
 * whatever program opened it. Each rule says when it is harmless, because each of them can be.
 */

import type { Connection, Login, Process } from './sources.js';

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface Step {
  text: string;
  /** To copy in a terminal. Never run by Hawkeye. */
  command?: string;
}

export interface Signal {
  rule: string;
  severity: Severity;
  /** What an exception covers: the same thing seen again, whatever its process number. */
  key: string;
  /** This occurrence. Closing an incident does not open it again for the same one. */
  instance: string;
  title: string;
  why: string;
  /** When this is harmless. */
  normal: string;
  facts: Record<string, string>;
  steps: Step[];
  process: { pid: number; started: string; path: string } | null;
}

export const RULES: Record<string, string> = {
  'service-shell': 'A server opened a shell',
  'shell-network': 'A shell talks to another machine',
  'temp-network': 'A program in a temporary folder uses the network',
  'new-port': 'A new program accepts connections',
  'startup-change': 'Something new starts by itself or lets somebody in',
  'internal-scan': 'One program contacts many machines of the local network',
  'many-connections': 'One address holds many connections',
  'login-guess': 'Somebody tries passwords',
  'login-after-failures': 'A login worked after many failures',
  'web-probe': 'Somebody looks for forgotten files on the website',
  'web-leak': 'The website answered a request for a private file',
  'web-scraping': 'One address reads the website like a robot',
  'web-attack': 'Requests written to attack the website',
  'web-guess': 'One address is refused again and again',
  program: 'A program with several signs of malicious software',
  'agent-launch': 'An agent was started in an unusual way',
  'hidden-tracker': 'An application hides who receives its data',
  'app-update': 'An update of an application added something hidden or personal',
  'tracker-data': 'An application sent something personal to a tracker',
};

export const SHELLS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'fish',
  'csh',
  'tcsh',
  'busybox',
]);
const NETCATS = new Set(['nc', 'ncat', 'netcat', 'socat']);
const FETCHERS = new Set(['curl', 'wget', ...NETCATS]);
/** Servers that have no reason to open a shell. `node`, `java` and `python` do it all day. */
const SERVERS =
  /^(nginx|httpd|apache2|caddy|lighttpd|haproxy|varnishd|php-fpm[\d.]*|php-cgi|postgres|mysqld|mariadbd|mongod|redis-server|memcached|named|vsftpd|proftpd|smbd)$/;

export const isTemporary = (path: string): boolean =>
  /^(\/private)?\/(tmp|var\/tmp)\/|^\/dev\/shm\//.test(path);

const isPrivate = (host: string): boolean =>
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|f[cd][0-9a-f]{2}:)/i.test(host);

export const LIMITS = {
  internalHosts: 15,
  connections: 50,
  loginFailures: 10,
  loginFailuresBefore: 5,
};

export interface Snapshot {
  processes: Process[] | null;
  connections: Connection[] | null;
  startup: Record<string, string> | null;
  /** The last ten minutes. */
  logins: Login[] | null;
}

/** What was there before. `null`: never looked, so nothing can be called new. */
export interface Seen {
  ports: string[] | null;
  startup: Record<string, string> | null;
}

const one = (process: Process) => ({
  pid: process.pid,
  started: process.started,
  path: process.path,
});
const look = (pid: number): Step => ({
  text: 'See what it is and what it has open.',
  command: `lsof -nP -p ${pid} | less`,
});
const STOP: Step = {
  text: 'If you do not know it, use Pause: it stops without being closed, and you can let it go on.',
};
const address = (host: string, port: number): string =>
  host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;

export function detect(
  now: Snapshot,
  seen: Seen,
  isLocal: (host: string) => boolean,
): { signals: Signal[]; seen: Seen } {
  const signals: Signal[] = [];
  const byPid = new Map((now.processes ?? []).map((p) => [p.pid, p]));
  const parent = (p: Process): Process | undefined => byPid.get(p.ppid);

  for (const process of now.processes ?? []) {
    const from = parent(process);
    if (from && SERVERS.test(from.name) && (SHELLS.has(process.name) || FETCHERS.has(process.name)))
      signals.push({
        rule: 'service-shell',
        severity: 'high',
        key: `${from.name}>${process.name}`,
        instance: `${process.pid} ${process.started}`,
        title: `${from.name} started ${process.name}`,
        why: `${from.name} answers requests. When an attacker gets in through a flaw, known or not, the first thing they do is often to open a shell from it.`,
        normal: `Some sites call a command on purpose, and a database can run a backup script.`,
        facts: { server: `${from.path} (${from.pid})`, started: process.path, user: process.user },
        steps: [look(process.pid), STOP, { text: `Read the log of ${from.name} for that minute.` }],
        process: one(process),
      });
  }

  const outside = (now.connections ?? []).filter(
    (c) => c.remote && c.state !== 'LISTEN' && !isLocal(c.remote.host),
  );
  const reported = new Set<string>();
  const hosts = new Map<string, { process: Process; port: number; hosts: Set<string> }>();
  for (const { pid, remote, local } of outside) {
    const process = pid === null ? undefined : byPid.get(pid);
    if (!process) continue;
    const id = `${process.pid} ${process.started}`;
    const child = NETCATS.has(process.name)
      ? now.processes!.find((p) => p.ppid === process.pid && SHELLS.has(p.name))
      : undefined;
    if ((SHELLS.has(process.name) || child) && !reported.has(id)) {
      reported.add(id);
      const from = parent(process);
      signals.push({
        rule: 'shell-network',
        severity: 'critical',
        key: `${process.name}>${remote!.host}`,
        instance: id,
        title: `${process.name} is connected to ${address(remote!.host, remote!.port)}`,
        why: 'A shell does not open connections itself. When it holds one, somebody on the other side can often type commands here.',
        normal:
          'A script can do it on purpose, and a program can leave a connection open by mistake.',
        facts: {
          program: process.path,
          user: process.user,
          'started by': from ? `${from.name} (${from.pid})` : 'a program that ended',
          to: address(remote!.host, remote!.port),
          from: address(local.host, local.port),
        },
        steps: [look(process.pid), STOP],
        process: one(process),
      });
    }
    if (isTemporary(process.path) && !reported.has(`temp ${id}`)) {
      reported.add(`temp ${id}`);
      signals.push({
        rule: 'temp-network',
        severity: 'high',
        key: process.path,
        instance: id,
        title: `${process.name} runs from a temporary folder and is connected outside`,
        why: 'Programs are not installed there. What an attacker brings often is.',
        normal: 'Installers and programs you just built can run there for a while.',
        facts: {
          program: process.path,
          user: process.user,
          to: address(remote!.host, remote!.port),
        },
        steps: [look(process.pid), STOP],
        process: one(process),
      });
    }
    if (isPrivate(remote!.host)) {
      const key = `${id} ${remote!.port}`;
      const group = hosts.get(key) ?? { process, port: remote!.port, hosts: new Set<string>() };
      group.hosts.add(remote!.host);
      hosts.set(key, group);
    }
  }
  for (const { process, port, hosts: list } of hosts.values())
    if (list.size >= LIMITS.internalHosts)
      signals.push({
        rule: 'internal-scan',
        severity: 'high',
        key: `${process.path} ${port}`,
        instance: `${process.pid} ${process.started}`,
        title: `${process.name} contacts ${list.size} machines of the local network on port ${port}`,
        why: 'A program that tries every neighbour looks for another machine to enter.',
        normal: 'Backup, monitoring and printer tools also search the network.',
        facts: { program: process.path, port: String(port), machines: String(list.size) },
        steps: [look(process.pid), STOP],
        process: one(process),
      });

  // ── Ports ──

  const listening = (now.connections ?? []).filter((c) => c.state === 'LISTEN');
  const ports: string[] = [];
  const known = seen.ports && new Set(seen.ports);
  for (const { pid, local } of listening) {
    if (local.host !== '*' && isLocal(local.host) && !/^(0\.0\.0\.0|::)$/.test(local.host))
      continue;
    const process = pid === null ? undefined : byPid.get(pid);
    const strange =
      process !== undefined &&
      (SHELLS.has(process.name) || NETCATS.has(process.name) || isTemporary(process.path));
    // Above 49152 the system picks at random: only a strange program is worth a word.
    if (local.port >= 49152 && !strange) continue;
    const key = `${process?.name ?? 'unknown program'} ${local.port}`;
    if (ports.includes(key)) continue;
    ports.push(key);
    if (!strange && (!known || known.has(key))) continue;
    signals.push({
      rule: 'new-port',
      severity: strange ? 'high' : 'low',
      key,
      instance: process ? `${process.pid} ${process.started}` : key,
      title: `${process?.name ?? 'A program that is not named'} accepts connections on port ${local.port}`,
      why: strange
        ? 'This kind of program opens a door for somebody who connects from outside.'
        : 'Other machines of the network can reach it, unless a firewall stops them.',
      normal: 'A development server or an application you just started does this.',
      facts: {
        program: process?.path ?? 'unknown',
        port: String(local.port),
        ...(process ? { user: process.user } : {}),
      },
      steps: process ? [look(process.pid), STOP] : [],
      process: process ? one(process) : null,
    });
  }

  const open = new Set(listening.map((c) => c.local.port));
  const visitors = new Map<string, number>();
  for (const { remote, local, state } of outside)
    if (open.has(local.port) && /^(ESTABLISHED|SYN_RCVD|CLOSE_WAIT)$/.test(state))
      visitors.set(remote!.host, (visitors.get(remote!.host) ?? 0) + 1);
  for (const [host, times] of visitors)
    if (times >= LIMITS.connections)
      signals.push({
        rule: 'many-connections',
        severity: 'medium',
        key: host,
        instance: host,
        title: `${host} holds ${times} connections to this machine`,
        why: 'Robots that copy a site, and attacks that fill a server, look like this.',
        normal: 'A proxy or a company network puts many people behind one address.',
        facts: { address: host, connections: String(times) },
        steps: [{ text: 'Read the log of the server for this address, then limit it there.' }],
        process: null,
      });

  // ── What starts by itself ──

  if (now.startup && seen.startup)
    for (const path of new Set([...Object.keys(now.startup), ...Object.keys(seen.startup)])) {
      const before = seen.startup[path];
      const after = now.startup[path];
      if (before === after || after === undefined) continue;
      const door = /authorized_keys$|sshd_config$/.test(path);
      signals.push({
        rule: 'startup-change',
        severity: door ? 'high' : 'medium',
        key: path,
        instance: `${path} ${after}`,
        title: `${path} ${before === undefined ? 'is new' : 'was changed'}`,
        why: door
          ? 'This file decides who can log in to this machine from outside.'
          : path === '/etc/hosts'
            ? 'This file can send a known name to another machine.'
            : 'It starts a program without asking. This is how malicious software survives a restart.',
        normal: 'Installing or updating an application does this too.',
        facts: { file: path, before: before ?? 'did not exist', after },
        steps: [
          path === 'crontab'
            ? { text: 'Read your scheduled tasks.', command: 'crontab -l' }
            : {
                text: 'Read it. Did you install something at that time?',
                command: `less '${path.replace(/'/g, `'\\''`)}'`,
              },
        ],
        process: null,
      });
    }

  // ── Logins ──

  const failures = new Map<string, { users: Set<string>; times: number }>();
  for (const { ok, user, from } of [...(now.logins ?? [])].sort((a, b) => a.time - b.time)) {
    if (isLocal(from)) continue;
    const row = failures.get(from) ?? { users: new Set<string>(), times: 0 };
    failures.set(from, row);
    if (!ok) {
      row.times++;
      row.users.add(user);
    } else if (row.times >= LIMITS.loginFailuresBefore)
      signals.push({
        rule: 'login-after-failures',
        severity: 'critical',
        key: `${from} ${user}`,
        instance: `${from} ${user}`,
        title: `${user} logged in from ${from} after ${row.times} failures`,
        why: 'Somebody who guesses a password fails many times, then succeeds once.',
        normal: 'It can be you, with a password you had forgotten.',
        facts: { address: from, account: user, failures: String(row.times) },
        steps: [
          { text: 'See who is connected now.', command: 'who' },
          { text: 'If it is not you, turn off Remote Login and change this password.' },
        ],
        process: null,
      });
  }
  for (const [from, { users, times }] of failures)
    if (times >= LIMITS.loginFailures)
      signals.push({
        rule: 'login-guess',
        severity: 'medium',
        key: from,
        instance: from,
        title: `${from} failed to log in ${times} times in ten minutes`,
        why: 'Robots try common names and passwords on every machine they can reach.',
        normal: 'A program of yours can hold an old password.',
        facts: {
          address: from,
          accounts: [...users].slice(0, 10).join(', '),
          failures: String(times),
        },
        steps: [
          {
            text: 'Accept keys only, not passwords, or close Remote Login when you do not use it.',
          },
        ],
        process: null,
      });

  return {
    signals,
    seen: {
      ports: now.connections
        ? [...new Set([...(seen.ports ?? []), ...ports])].slice(-500)
        : seen.ports,
      startup: now.startup ?? seen.startup,
    },
  };
}

/** Programs that talk to other machines now: counts only, never the addresses. */
export interface Caller {
  name: string;
  path: string;
  hosts: number;
  ports: number[];
}

export function callers(now: Snapshot, isLocal: (host: string) => boolean): Caller[] | null {
  if (!now.connections || !now.processes) return null;
  const byPid = new Map(now.processes.map((p) => [p.pid, p]));
  const found = new Map<string, { name: string; hosts: Set<string>; ports: Set<number> }>();
  for (const { pid, remote, state } of now.connections) {
    if (!remote || state === 'LISTEN' || isLocal(remote.host)) continue;
    const process = pid === null ? undefined : byPid.get(pid);
    const path = process?.path ?? '';
    const row = found.get(path) ?? {
      name: process?.name ?? 'A program that ended',
      hosts: new Set<string>(),
      ports: new Set<number>(),
    };
    row.hosts.add(remote.host);
    row.ports.add(remote.port);
    found.set(path, row);
  }
  return [...found]
    .map(([path, { name, hosts, ports }]) => ({
      name,
      path,
      hosts: hosts.size,
      ports: [...ports].sort((a, b) => a - b).slice(0, 10),
    }))
    .sort((a, b) => b.hosts - a.hosts || a.name.localeCompare(b.name));
}
