/**
 * Reads the files of each installed application once, then again each time they change, and says what
 * the new version added. Nothing is started, and the files of a person are not read.
 *
 * It does not say what hidden code does: it says that it appeared, and with which version. What a
 * server turns on later, in code that was already there, changes no file and is not seen.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { basename, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';
import { runSelf } from '../../run-self.js';
import { hiddenTracker, PURPOSES, trackerOf, type AskAlias, type Purpose } from '../../trackers.js';
import { compareApps, type AppChange, type AppReport } from '../app.js';
import { incidents } from './incidents.js';
import type { Severity, Signal } from './signals.js';
import type { Source } from './sources.js';

/** A company whose server is written in the files. It does not prove that it is called. */
export interface Named {
  host: string;
  company: string;
  purpose: Purpose;
  /** Real name of the server, when the host does not say whose it is. */
  target: string | null;
}

export interface AppCode {
  path: string;
  app: string;
  version: string | null;
  read: string;
  named: Named[];
  /** Names that got no answer: one of them can hide a company. */
  unanswered: number;
  /** What the last update added, when something deserved a look. */
  update: { from: string; to: string; at: string; added: string[] } | null;
  /** Why the files could not be read. */
  problem: string | null;
}
interface Kept extends AppCode {
  stamp: string;
}

const KEY = 'machine:code:';
const SOURCE = 'machine:code-source';
const MINUTE = 60_000;
/** A person who just logged in needs the computer more than we do. */
const FIRST = 2 * MINUTE;
const PAUSE = 20_000;
const RETRY = 24 * 60 * MINUTE;
/** Without network, the names got no answer: they are asked again, without reading the files. */
const ASK_AGAIN = 60 * MINUTE;

// ── Companies named in the code ──

/** Most of the names in an application are links to read. Asking about them all would tell the DNS
 * server what is installed: only the names of the maker, and those that say they collect, are asked. */
const MOST_NAMES = 100;
const COLLECTS =
  /^(s-cdn|data|events?|metrics?|smetrics|stats?|telemetry|analytics|track(ing|er)?|collect(or)?|logs?|logging|beacon|sst|t|e)\d?\./;
const TO_READ = new Set(
  'docs developer developers help support blog status community learn'.split(' '),
);
/** Their own website, which a comment or a licence can name. */
const WEBSITES =
  /^(www\.)?(sentry\.io|amplitude\.com|mixpanel\.com|segment\.(com|io)|branch\.io|sift(science)?\.com|fullstory\.com|hotjar\.com|bugsnag\.com|statsig\.com|plausible\.io|usefathom\.com|adjust\.com|appsflyer\.com|criteo\.com|arkoselabs\.com|piwik\.pro|stape\.io|parsely\.com)$/;
/** Chromium holds a list of advertising servers to slow them down. Most applications contain it. */
const CHROMIUM = 'c.googlesyndication.com';

export function namedIn({ hosts, id }: Pick<AppReport, 'hosts' | 'id'>): {
  plain: Named[];
  ask: string[];
} {
  const useful = hosts.filter(
    (host) => !WEBSITES.test(host) && !host.split('.').some((part) => TO_READ.has(part)),
  );
  const chromium = hosts.includes(CHROMIUM);
  const plain = useful.flatMap((host): Named[] => {
    const who = trackerOf(host);
    return who && !(chromium && who.company.startsWith('Google '))
      ? [{ host, ...who, target: null }]
      : [];
  });
  const makers = new Set(id.toLowerCase().split('.').slice(1));
  const ask = useful
    .filter((host) => !trackerOf(host) && host.split('.').length > 2)
    .filter((host) => COLLECTS.test(host) || makers.has(host.split('.').at(-2)!))
    .sort((a, b) => Number(COLLECTS.test(b)) - Number(COLLECTS.test(a)) || a.localeCompare(b));
  return { plain, ask: ask.slice(0, MOST_NAMES) };
}

// ── What an update added ──

/** Text from the files of an application: it can hold anything. */
const clean = (text: string, most = 200): string =>
  // eslint-disable-next-line no-control-regex
  text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, most);

const hash = (text: string): string => createHash('sha256').update(text).digest('hex');

export interface Update {
  severity: Severity;
  added: string[];
}

/** What deserves a look in an update, or null. New addresses and libraries are in most of them. */
export function judgeUpdate(changes: AppChange[], companies: Named[]): Update | null {
  const of = (...kinds: AppChange['kind'][]): AppChange[] =>
    changes.filter((c) => kinds.includes(c.kind) && c.level === 'high');
  const hidden = companies.filter((c) => c.target);
  const strong = of('signature', 'opaque', 'identifier');
  const weak = of('right', 'usage');
  if (strong.length + weak.length + companies.length === 0) return null;
  const serious = of('signature', 'opaque').length > 0 || (strong.length > 0 && hidden.length > 0);
  return {
    severity: serious ? 'high' : strong.length + companies.length > 0 ? 'medium' : 'low',
    added: [
      ...[...strong, ...weak].map((c) => clean(c.text)),
      ...companies.map((c) =>
        clean(
          `names ${c.company} (${PURPOSES[c.purpose]})${c.target ? `, hidden behind ${c.host}` : ''}`,
        ),
      ),
    ],
  };
}

const LISTED = 6;

export function updateSignal(
  { app, path }: Pick<AppCode, 'app' | 'path'>,
  from: string,
  to: string,
  stamp: string,
  { severity, added }: Update,
): Signal {
  const more = added.length - LISTED;
  return {
    rule: 'app-update',
    severity,
    key: `${path} ${hash([...added].sort().join('\n')).slice(0, 16)}`,
    instance: `${to} ${hash(stamp).slice(0, 16)}`,
    title: `An update of ${app} added something to look at`,
    why: `From version ${from} to ${to}: ${added.slice(0, LISTED).join('; ')}${more > 0 ? `; and ${more} more` : ''}. This says what appeared, not what it does.`,
    normal:
      'A new feature often needs a new right or a new library, and some makers protect their code against copies. The notes of this version may explain it.',
    facts: { application: path, before: from, now: to },
    steps: [
      { text: `Read the notes of version ${to}, or ask its maker what this is for.` },
      { text: 'Refuse a new permission that macOS asks for when you do not see why.' },
      { text: 'If you no longer need this application, remove it. Hawkeye does not block it.' },
    ],
    process: null,
  };
}

const hiddenSignal = (app: string, { host, company, purpose, target }: Named): Signal => ({
  rule: 'hidden-tracker',
  severity: 'medium',
  // The same as when the application contacts it: one answer of the person is enough.
  key: `${app} ${host}`,
  // Not the same: when it is really contacted, a closed one is reported again.
  instance: `named ${host} ${company}`,
  title: `${app} names ${company} under the name ${host}`,
  why: `This name is written in the application. It looks like a server of the maker, and it leads to ${target}, of ${company}: ${PURPOSES[purpose]}. This does not prove that it was called.`,
  normal:
    'Fraud detection, statistics and crash reports are common, and the privacy policy of the maker may name this company.',
  facts: {
    application: app,
    server: host,
    'real name': target!,
    company,
    'used for': PURPOSES[purpose],
  },
  steps: [
    { text: `Look for ${company} in the privacy settings and the privacy policy of ${app}.` },
    { text: 'Check the real name yourself.', command: `dig +short ${host} CNAME` },
  ],
  process: null,
});

// ── The applications ──

const FOLDERS = ['/Applications', join(homedir(), 'Applications')];

export const installed = (folders = FOLDERS): string[] =>
  folders
    .flatMap((folder) => {
      try {
        return readdirSync(folder)
          .filter((name) => name.endsWith('.app'))
          .map((name) => join(folder, name));
      } catch {
        return [];
      }
    })
    .sort();

/** Changes with each update, without reading the whole application. */
export function stampOf(app: string): string | null {
  const parts = ['Info.plist', '_CodeSignature/CodeResources', 'Resources/app.asar'].map((name) => {
    try {
      const { size, mtimeMs, ino } = statSync(join(app, 'Contents', name));
      return `${size} ${mtimeMs} ${ino}`;
    } catch {
      return '';
    }
  });
  return parts.some(Boolean) ? parts.join('|') : null;
}

const fileOf = (home: string, path: string): string =>
  join(home, 'apps', 'last', `${hash(path).slice(0, 32)}.json.gz`);

const before = (home: string, path: string): AppReport | null => {
  try {
    return JSON.parse(gunzipSync(readFileSync(fileOf(home, path))).toString('utf8')) as AppReport;
  } catch {
    return null;
  }
};

const kept = (store: GuardStore): Kept[] =>
  store.list(KEY).map(({ value }) => JSON.parse(value) as Kept);

/** What the pages show. */
export const appCodes = (store: GuardStore): AppCode[] =>
  kept(store)
    .map(({ stamp: _, ...shown }) => shown)
    .sort((a, b) => a.app.localeCompare(b.app));

export function codeSource(store: GuardStore): Source {
  const saved = store.get(SOURCE);
  return saved
    ? (JSON.parse(saved) as Source)
    : {
        id: 'code',
        state: 'off',
        detail:
          platform() === 'darwin'
            ? 'The files of the applications are read by the monitor, a few minutes after it starts.'
            : 'Only the applications of macOS are read.',
      };
}

interface Result {
  path: string;
  stamp: string;
  report: AppReport | null;
  named: Named[];
  unanswered: number;
  problem: string | null;
}

export interface UpdatesOptions {
  folders?: string[];
  read?: (path: string, home: string, signal: AbortSignal) => Promise<AppReport>;
  ask?: AskAlias;
  /** Before the first application, and between two of them, in milliseconds. */
  first?: number;
  pause?: number;
}

/** One application at a time, in another process, while the rest of the watch goes on. */
export class Updates {
  private next: number | null = null;
  private busy = false;
  private done: Result[] = [];
  private readonly end = new AbortController();

  constructor(private readonly options: UpdatesOptions = {}) {}

  stop(): void {
    this.end.abort();
  }

  /** Writes what ended since the last call, then starts at most one reading. */
  step(store: GuardStore, now = Date.now()): Signal[] {
    if (platform() !== 'darwin') return [];
    const signals = this.done.splice(0).flatMap((result) => this.keep(store, result, now));
    this.next ??= now + (this.options.first ?? FIRST);
    if (this.busy || now < this.next) return signals;

    const known = new Map(kept(store).map((k) => [k.path, k]));
    const paths = installed(this.options.folders);
    for (const path of known.keys())
      if (!paths.includes(path)) {
        store.forget(KEY + path);
        rmSync(fileOf(store.home, path), { force: true });
      }
    const waiting = paths.flatMap((path) => {
      const old = known.get(path);
      const stamp = stampOf(path) ?? 'none';
      if (!old || old.stamp !== stamp) return [{ path, stamp, last: null }];
      const age = now - Date.parse(old.read);
      if (old.problem) return age > RETRY ? [{ path, stamp, last: null }] : [];
      return old.unanswered > 0 && age > ASK_AGAIN
        ? [{ path, stamp, last: before(store.home, path) }]
        : [];
    });
    this.say(store, paths, waiting.length);
    const [first] = waiting;
    if (first) {
      this.busy = true;
      void this.look(first, store.home).then((result) => {
        if (result) this.done.push(result);
        this.busy = false;
        this.next = Date.now() + (this.options.pause ?? PAUSE);
      });
    }
    return signals;
  }

  private say(store: GuardStore, paths: string[], waiting: number): void {
    const failed = kept(store).filter((k) => k.problem).length;
    const source: Source = {
      id: 'code',
      state: 'limited',
      detail: [
        `${paths.length - waiting} of ${paths.length} applications read from their files${waiting > 0 ? ', the others follow one by one' : ''}. Each one is read again when it is updated.`,
        ...(failed > 0 ? [`${failed} could not be read.`] : []),
        'Files that are encrypted are reported, not understood. What a server turns on later, extensions, and programs outside the folders of applications are not seen.',
      ].join(' '),
    };
    store.set(SOURCE, JSON.stringify(source));
  }

  /** Never throws. Null when the application changed while it was read: an update is going on. */
  private async look(
    { path, stamp, last }: { path: string; stamp: string; last: AppReport | null },
    home: string,
  ): Promise<Result | null> {
    const { signal } = this.end;
    const read =
      this.options.read ??
      (async () => {
        const args = ['inspect-app', path, '--json'];
        return (await runSelf<{ report: AppReport }>(args, home, home, signal)).report;
      });
    const result = { path, stamp, report: null, named: [], unanswered: 0, problem: null };
    try {
      if (stamp === 'none') throw new Error('It is not built like an application of macOS');
      const report = last ?? (await read(path, home, signal));
      if (stampOf(path) !== stamp) return null;
      const { plain, ask } = namedIn(report);
      const hidden: Named[] = [];
      let unanswered = 0;
      for (const host of ask)
        try {
          const found = await hiddenTracker(host, this.options.ask);
          if (found) hidden.push({ host, ...found });
        } catch {
          unanswered++;
        }
      return { ...result, report, named: [...hidden, ...plain], unanswered };
    } catch (error) {
      if (signal.aborted) return null;
      return {
        ...result,
        problem: clean(error instanceof Error ? error.message : String(error)),
      };
    }
  }

  private keep(store: GuardStore, result: Result, now: number): Signal[] {
    const { path, stamp, report, named, unanswered, problem } = result;
    const old = kept(store).find((k) => k.path === path) ?? null;
    const at = new Date(now).toISOString();
    if (!report) {
      // The version before stays the one to compare with.
      const app = old?.app ?? basename(path, '.app');
      const row: Kept = {
        ...(old ?? { version: null, named: [], unanswered: 0, update: null }),
        ...{ path, app, stamp, problem, read: at },
      };
      store.set(KEY + path, JSON.stringify(row));
      return [];
    }
    const app = clean(report.name, 80);
    const version = clean(report.version, 40);
    const last = before(store.home, path);
    const isNew = (n: Named): boolean => !last?.hosts.includes(n.host);
    const found = last && judgeUpdate(compareApps(last, report), named.filter(isNew));
    const from = last ? clean(last.version, 40) : '';
    const row: Kept = {
      ...{ path, app, version, stamp, named, unanswered, problem, read: at },
      update: found
        ? { from, to: version, at, added: found.added.slice(0, 50) }
        : old?.version === version
          ? old.update
          : null,
    };
    const met = new Set(
      incidents(store).flatMap((i) => (i.rule === 'hidden-tracker' ? [i.key] : [])),
    );
    mkdirSync(join(store.home, 'apps', 'last'), { recursive: true, mode: 0o700 });
    writeFileSync(fileOf(store.home, path), gzipSync(JSON.stringify(report)), { mode: 0o600 });
    store.set(KEY + path, JSON.stringify(row));
    return [
      ...(found ? [updateSignal({ app, path }, from, version, stamp, found)] : []),
      // Already seen contacting it: that says more than its name in a file.
      ...named
        .filter((n) => n.target && !met.has(`${app} ${n.host}`))
        .map((n) => hiddenSignal(app, n)),
    ];
  }
}
