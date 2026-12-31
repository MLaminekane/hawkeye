/**
 * Which companies the applications of this machine talk to, read from what they keep on the disk.
 *
 * Applications built with web technology (Claude, Codex, VS Code, Slack) keep a list of the servers
 * they used, and a cache whose entries begin with the full address of the request. An address can
 * hold the title of a conversation or an e-mail. Only the kind of what was found leaves this file,
 * never the value, and the content of an answer is never read.
 */

import { existsSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { hiddenTracker, PURPOSES, trackerOf, type AskAlias, type Purpose } from '../../trackers.js';
import type { Signal } from './signals.js';
import type { Reading } from './sources.js';

/** What a request said about a person. */
export type Sent = 'title' | 'address' | 'email';
export const SENT: Record<Sent, string> = {
  title: 'the title of a page or conversation',
  address: 'the address of a conversation',
  email: 'an e-mail address',
};

export interface Contact {
  host: string;
  company: string;
  purpose: Purpose;
  /** Real name of the server, when the host does not say whose it is. */
  target: string | null;
  /** Requests still in the cache. */
  requests: number;
  /** Most values in one of them. A description of the device needs many. */
  values: number;
  sent: Sent[];
}

export interface AppTraffic {
  app: string;
  /** Servers that it remembers, trackers or not. */
  hosts: number;
  trackers: Contact[];
}

export interface Request {
  values: number;
  sent: Sent[];
}

/** Browsers: what they contact is what a person visits, not what the application does. */
const BROWSERS = /^(Vivaldi|Chromium|chromium|Comet|Dia|Opera|com\.operasoftware\..*)$/;
/** Of one application. More would slow the watch down. */
const MOST_FILES = 5000;
const MOST_BYTES = 10 * 1024 * 1024;
const LONGEST = 64 * 1024;

const HOST = /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/;
const hostOf = (url: string): string | null => {
  try {
    const { protocol, hostname } = new URL(url);
    return /^(https?|wss?):$/.test(protocol) && HOST.test(hostname) && !/^[\d.]+$/.test(hostname)
      ? hostname
      : null;
  } catch {
    return null;
  }
};

const TITLE = /^(t|dt|title|page_?title)$/i;
const CONVERSATION = /\/(c|chat|chats|conversation|thread|threads|share)\/[0-9a-f-]{16,}/i;
const EMAIL = /[^\s@/?&=]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/i;

/** Says what kind of thing an address carries. The value itself goes nowhere. */
export function readRequest(url: string): Request {
  const sent = new Set<Sent>();
  let values = 0;
  try {
    for (const [name, value] of new URL(url).searchParams) {
      values++;
      // One word can be a code. Several words are a sentence that somebody can read.
      if (TITLE.test(name) && /\p{L}{2,}\s+\S/u.test(value)) sent.add('title');
      if (CONVERSATION.test(value)) sent.add('address');
      if (EMAIL.test(value)) sent.add('email');
    }
  } catch {
    // Not an address.
  }
  return { values, sent: [...sent] };
}

/** The start of a cache file of Chromium: a fixed number, a version, the length of the key. */
const MAGIC = 0xfcfb6d1ba7725c30n;
const HEADER = 24;

/** `1/0/_dk_https://page https://page https://server/path`: the request is the last one. */
export function readKey(start: Buffer): string | null {
  if (start.length < HEADER || start.readBigUInt64LE(0) !== MAGIC) return null;
  const key = start.subarray(HEADER, HEADER + start.readUInt32LE(12)).toString('utf8');
  return /(https?:\/\/\S+)$/.exec(key.split(' ').at(-1)!)?.[1] ?? null;
}

async function cachedRequest(path: string): Promise<string | null> {
  const file = await open(path, 'r');
  try {
    const head = Buffer.alloc(4096);
    const { bytesRead } = await file.read(head, 0, head.length, 0);
    if (bytesRead < HEADER) return null;
    const length = HEADER + Math.min(head.readUInt32LE(12), LONGEST);
    if (length <= bytesRead) return readKey(head.subarray(0, bytesRead));
    const whole = Buffer.alloc(length);
    const { bytesRead: more } = await file.read(whole, 0, length, 0);
    return readKey(whole.subarray(0, more));
  } finally {
    await file.close();
  }
}

export function readServers(text: string): string[] {
  const { net } = JSON.parse(text) as {
    net?: { http_server_properties?: { servers?: { server?: unknown }[] } };
  };
  return (net?.http_server_properties?.servers ?? [])
    .map(({ server }) => (typeof server === 'string' ? hostOf(server) : null))
    .filter((host) => host !== null);
}

interface Traces {
  hosts: Map<string, Request & { requests: number }>;
  /** A file that exists and could not be read. */
  failed: number;
  cut: boolean;
}

async function tracesOf(folders: string[]): Promise<Traces | null> {
  const out: Traces = { hosts: new Map(), failed: 0, cut: false };
  let found = false;
  for (const folder of folders) {
    const history = join(folder, 'Network Persistent State');
    const info = await stat(history).catch(() => null);
    if (info?.isFile()) {
      found = true;
      try {
        if (info.size > MOST_BYTES) throw new Error('too big');
        for (const host of readServers(await readFile(history, 'utf8')))
          if (!out.hosts.has(host)) out.hosts.set(host, { requests: 0, values: 0, sent: [] });
      } catch {
        out.failed++;
      }
    }
    const cache = join(folder, 'Cache', 'Cache_Data');
    if (!existsSync(cache)) continue;
    const entries = await readdir(cache, { withFileTypes: true }).catch(() => null);
    if (!entries) {
      found = true;
      out.failed++;
      continue;
    }
    const files = entries.filter((e) => e.isFile() && e.name.endsWith('_0'));
    if (files.length > 0) found = true;
    if (files.length > MOST_FILES) out.cut = true;
    for (const { name } of files.slice(0, MOST_FILES)) {
      // The application removes its files while they are read.
      const url = await cachedRequest(join(cache, name)).catch(() => null);
      const host = url && hostOf(url);
      if (!host) continue;
      const { values, sent } = readRequest(url);
      const row = out.hosts.get(host) ?? { requests: 0, values: 0, sent: [] };
      out.hosts.set(host, {
        requests: row.requests + 1,
        values: Math.max(row.values, values),
        sent: [...new Set([...row.sent, ...sent])],
      });
    }
  }
  return found ? out : null;
}

/** Folders of each application. `Partitions` is left out: it holds the sites a person visits. */
async function applications(home: string): Promise<Map<string, string[]>> {
  const bases =
    platform() === 'darwin'
      ? [join(home, 'Library/Application Support'), join(home, 'Library/Caches')]
      : [join(home, '.config'), join(home, '.cache')];
  const out = new Map<string, string[]>();
  for (const base of bases)
    for (const entry of await readdir(base, { withFileTypes: true }).catch(() => []))
      if (entry.isDirectory() && !BROWSERS.test(entry.name))
        out.set(entry.name, [
          ...(out.get(entry.name) ?? []),
          join(base, entry.name),
          join(base, entry.name, 'Default'),
        ]);
  return out;
}

const FRESH = 6 * 60 * 60_000;

export class Apps {
  private readonly names = new Map<
    string,
    { at: number; hidden: Awaited<ReturnType<typeof hiddenTracker>> }
  >();

  constructor(
    private readonly home = homedir(),
    private readonly ask?: AskAlias,
  ) {}

  async read(now = Date.now()): Promise<Reading<AppTraffic[]>> {
    if (platform() !== 'darwin' && platform() !== 'linux')
      return {
        source: { id: 'apps', state: 'off', detail: 'Only macOS and Linux are supported.' },
        data: null,
      };
    const traces = new Map<string, Traces>();
    for (const [app, folders] of await applications(this.home)) {
      const found = await tracesOf(folders);
      if (found) traces.set(app, found);
    }
    if (traces.size === 0)
      return {
        source: {
          id: 'apps',
          state: 'off',
          detail: 'No application keeps a history of its servers in a form that is known here.',
        },
        data: null,
      };

    const hosts = [...new Set([...traces.values()].flatMap((t) => [...t.hosts.keys()]))].filter(
      (host) => !trackerOf(host),
    );
    const silent = new Set<string>();
    const work = hosts.filter((h) => now - (this.names.get(h)?.at ?? -Infinity) > FRESH);
    const next = async (): Promise<void> => {
      for (let host = work.pop(); host; host = work.pop())
        try {
          this.names.set(host, { at: now, hidden: await hiddenTracker(host, this.ask) });
        } catch {
          // An old answer is not shown as a new one.
          this.names.delete(host);
          silent.add(host);
        }
    };
    await Promise.all(Array.from({ length: 8 }, next));

    const data = [...traces]
      .map(([app, { hosts: list }]) => ({
        app,
        hosts: list.size,
        trackers: [...list]
          .flatMap(([host, request]): Contact[] => {
            const plain = trackerOf(host);
            const hidden = plain ? null : (this.names.get(host)?.hidden ?? null);
            const who = plain ?? hidden;
            return who
              ? [
                  {
                    host,
                    company: who.company,
                    purpose: who.purpose,
                    target: hidden?.target ?? null,
                    ...request,
                  },
                ]
              : [];
          })
          .sort((a, b) => a.host.localeCompare(b.host)),
      }))
      .sort((a, b) => b.trackers.length - a.trackers.length || a.app.localeCompare(b.app));
    const unread = [...traces.values()].reduce((sum, t) => sum + t.failed, 0);
    const detail = [
      `${traces.size} applications built with web technology: the servers they remember, and the addresses still in their cache. Browsers, other applications, what is sent in the body of a request, and what a company passes on from its own servers are not seen.`,
      ...(silent.size > 0
        ? [`The real name of ${silent.size} of ${hosts.length} servers could not be asked.`]
        : []),
      ...(unread > 0 ? [`${unread} files could not be read.`] : []),
      ...([...traces.values()].some((t) => t.cut)
        ? [`Only ${MOST_FILES} files of the largest caches were read.`]
        : []),
    ].join(' ');
    const useless = hosts.length > 0 && silent.size === hosts.length;
    return { source: { id: 'apps', state: useless ? 'failed' : 'limited', detail }, data };
  }
}

const NORMAL =
  'Fraud detection, statistics and crash reports are common, and the privacy policy of the maker may name this company. An extension, or a page opened inside the application, can also be the one that did it.';

export function appSignals(list: AppTraffic[]): Signal[] {
  const signals: Signal[] = [];
  for (const { app, trackers } of list)
    for (const c of trackers) {
      const facts = {
        application: app,
        server: c.host,
        ...(c.target ? { 'real name': c.target } : {}),
        company: c.company,
        'used for': PURPOSES[c.purpose],
        ...(c.requests > 0
          ? {
              'requests in the cache': String(c.requests),
              'most values in one request': String(c.values),
            }
          : {}),
      };
      const steps = [
        {
          text: `Look for ${c.company} in the privacy settings and the privacy policy of ${app}.`,
        },
        ...(c.target
          ? [{ text: 'Check the real name yourself.', command: `dig +short ${c.host} CNAME` }]
          : []),
        {
          text: `To refuse it, block ${c.host} in a firewall for applications, such as LuLu or Little Snitch. Signing in can stop working. Hawkeye does not block it.`,
        },
      ];
      const common = { normal: NORMAL, facts, steps, process: null };
      if (c.target)
        signals.push({
          ...common,
          rule: 'hidden-tracker',
          severity: 'medium',
          key: `${app} ${c.host}`,
          instance: `${c.host} ${c.company}`,
          title: `${app} contacts ${c.company} under the name ${c.host}`,
          why: `This name looks like a server of the maker, and it leads to ${c.target}, of ${c.company}: ${PURPOSES[c.purpose]}. A tool that blocks trackers by their name does not see it. This alone does not say what was sent.`,
        });
      if (c.sent.length > 0) {
        const what = c.sent.map((kind) => SENT[kind]).join(' and ');
        signals.push({
          ...common,
          rule: 'tracker-data',
          severity: c.target ? 'high' : 'medium',
          key: `${app} ${c.host} ${[...c.sent].sort().join('+')}`,
          instance: `${c.host} ${[...c.sent].sort().join('+')}`,
          title: `${app} sent ${what} to ${c.company}`,
          why: `A request kept in the cache of the application shows it, in clear. Hawkeye does not keep the value.`,
          facts: { ...facts, sent: what },
        });
      }
    }
  return signals;
}
