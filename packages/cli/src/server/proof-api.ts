/** Journal, reports, applications, state of the machine: what a person checks after the facts. */

import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getDefaultConfig } from '../config.js';
import { sendAlert } from '../alerts.js';
import { chosenModel, DISCLAIMER, inWords, readCase } from '../commands/explain.js';
import { around, periodReport, select, signedJournal } from '../commands/journal.js';
import {
  CLI_ENTRY,
  loadGuardConfig,
  loadMachineConfig,
  version,
  type AlertTarget,
} from '../guard.js';
import { monitorAlive } from '../monitor.js';
import { teamServer, teamState } from '../team/member.js';
import { machines, serves } from '../team/server.js';
import {
  compareApps,
  keepReport,
  keptReport,
  type AppChange,
  type AppReport,
} from '../watch/app.js';
import { honeytokens } from '../watch/honeytokens.js';
import {
  acceptedInventory,
  acceptInventory,
  inventoryReference,
  type Change,
  type Inventory,
} from '../watch/inventory.js';
import { accept, close, forget, known, pause } from '../watch/machine/incidents.js';
import { machineReport } from '../watch/machine/index.js';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';
import { listAccess, type Identity } from './access.js';
import { readEvidence } from './evidence.js';
import type { Reply } from './guard-api.js';

const DAY = 24 * 60 * 60_000;
const ok = (body: unknown): Reply => ({ status: 200, body });
const bad = (error: string, status = 400): Reply => ({ status, body: { error } });

/** Applications that run agents or models. Only these can be read from the page. */
const APPS = [
  'Antigravity',
  'ChatGPT',
  'ChatGPT Atlas',
  'Claude',
  'Codex',
  'Comet',
  'Cursor',
  'Devin',
  'Gemini',
  'JetBrains AIR',
  'Kiro',
  'LM Studio',
  'Ollama',
  'Perplexity',
  'T3 Code',
  'Trae',
  'Visual Studio Code',
  'Warp',
  'Windsurf',
  'Zed',
];

export const knownApps = (folders = ['/Applications', join(homedir(), 'Applications')]): string[] =>
  folders
    .flatMap((folder) => APPS.map((name) => join(folder, `${name}.app`)))
    .filter((path) => existsSync(path));

/** Every other application, by the name of its folder. Reading one starts nothing. */
export const otherApps = (
  folders = ['/Applications', join(homedir(), 'Applications')],
): string[] => {
  const known = knownApps(folders);
  return folders
    .flatMap((folder) => {
      try {
        return readdirSync(folder)
          .filter((name) => name.endsWith('.app'))
          .map((name) => join(folder, name));
      } catch {
        return [];
      }
    })
    .filter((path) => !known.includes(path))
    .sort();
};

/** What the page shows of a report: the whole list of files can be several megabytes. */
export function summary(report: AppReport) {
  const { files, hosts, ...rest } = report;
  const of = (kind: string) => files.filter((f) => f.kind === kind);
  const list = (kind: string) =>
    of(kind)
      .sort((a, b) => b.size - a.size)
      .slice(0, 50)
      .map(({ path, size }) => ({ path, size }));
  return {
    ...rest,
    hosts: hosts.slice(0, 300),
    hostCount: hosts.length,
    files: files.length,
    programs: of('program').length,
    wasm: list('wasm'),
    opaque: list('opaque'),
  };
}

/** Runs one of our own commands in another process: reading an application takes seconds. */
function ask<T>(args: string[], cwd: string, home: string): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [CLI_ENTRY, ...args],
      {
        cwd,
        env: { ...process.env, HAWKEYE_HOME: home, NO_COLOR: '1' },
        maxBuffer: 256 * 1024 * 1024,
        timeout: 5 * 60_000,
      },
      (error, stdout, stderr) => {
        // Exit code 1 also means "something changed": only the text tells them apart.
        try {
          resolve(JSON.parse(stdout) as T);
        } catch {
          reject(new Error(stderr.trim() || error?.message || 'No answer'));
        }
      },
    );
  });
}

interface Scan {
  time: string;
  inventory: Inventory;
  changes: Change[];
  /** What could not be read. */
  problems: string[];
}

/** Hosts written in what the journal kept. */
export function destinations(
  entries: { action: string | null; tool: string | null; decision: string | null; time: string }[],
): { host: string; times: number; refused: number; last: string }[] {
  const found = new Map<string, { host: string; times: number; refused: number; last: string }>();
  for (const { action, tool, decision, time } of entries) {
    const text = action ?? '';
    const hosts =
      tool === 'network'
        ? [text.replace(/^connect /, '')]
        : [...text.matchAll(/https?:\/\/([a-z0-9.-]+(?::\d+)?)/gi)].map((m) => m[1]!.toLowerCase());
    for (const host of new Set(hosts)) {
      const row = found.get(host) ?? { host, times: 0, refused: 0, last: time };
      row.times++;
      if (decision === 'deny') row.refused++;
      if (time > row.last) row.last = time;
      found.set(host, row);
    }
  }
  return [...found.values()].sort((a, b) => b.last.localeCompare(a.last)).slice(0, 50);
}

const place = (target: AlertTarget): string => {
  try {
    return target.url ? new URL(target.url).host : (target.to ?? '');
  } catch {
    return 'an address that cannot be read';
  }
};

export class ProofApi {
  private scan: Scan | null = null;
  private busy = false;
  private readonly reports = new Map<string, { report: AppReport; changes: AppChange[] }>();

  constructor(
    private readonly store: GuardStore,
    private readonly project: string,
    private readonly verifyNow: () => ReturnType<GuardStore['verify']>,
  ) {}

  private reference(report: AppReport): AppReport | null {
    try {
      return JSON.parse(readFileSync(keptReport(this.store.home, report.id), 'utf8')) as AppReport;
    } catch {
      return null;
    }
  }

  private apps(): Reply {
    return ok({
      supported: process.platform === 'darwin',
      others: otherApps().filter((path) => !this.reports.has(path)),
      apps: [...new Set([...knownApps(), ...this.reports.keys()])].map((path) => {
        const read = this.reports.get(path);
        const saved = this.store.get(`app:${path}`);
        const kept = read ? this.reference(read.report) : null;
        return {
          path,
          report: read ? summary(read.report) : null,
          changes: read?.changes ?? [],
          reference: kept ? { version: kept.version, taken: kept.taken } : null,
          /** Read by this page before, in an earlier run of the dashboard. */
          lastRead: saved ? (JSON.parse(saved) as { version: string; taken: string }) : null,
        };
      }),
    });
  }

  private async inspect(path: unknown): Promise<Reply> {
    if (typeof path !== 'string' || ![...knownApps(), ...otherApps()].includes(path))
      return bad('This application is not in the list');
    const { report, changes } = await ask<{ report: AppReport; changes: AppChange[] }>(
      ['inspect-app', path, '--json'],
      this.project,
      this.store.home,
    );
    this.reports.set(path, { report, changes });
    this.store.set(`app:${path}`, JSON.stringify({ version: report.version, taken: report.taken }));
    return ok({ ok: true });
  }

  private acceptApp(path: unknown, who: Identity): Reply {
    const read = typeof path === 'string' ? this.reports.get(path) : undefined;
    if (!read) return bad('Read this application first', 409);
    keepReport(this.store.home, read.report);
    this.store.append({
      kind: 'policy',
      actor: who.name,
      tool: 'inspect-app',
      reason: `${read.report.name} ${read.report.version} accepted as the reference, ${read.changes.length} changes`,
    });
    // Compared with itself, nothing changed any more.
    this.reports.set(path as string, {
      report: read.report,
      changes: compareApps(read.report, read.report),
    });
    return ok({ ok: true });
  }

  private sentinel(): Reply {
    const { store } = this;
    const tokens = honeytokens(store);
    const week = select(store, { since: new Date(Date.now() - 7 * DAY).toISOString() });
    const { alerts } = loadMachineConfig(store.home);
    return ok({
      machine: machineReport(store),
      known: known(store),
      /** Told about an incident: only the addresses of the user file, never those of a project. */
      alerts: alerts.filter((t) => t.type !== 'siem').length,
      scan: this.scan,
      reference: acceptedInventory(store) !== null,
      accepted: inventoryReference(store),
      // How many, never where: this page is not a map of the traps.
      honeytokens: {
        planted: tokens.length,
        missing: tokens.filter(({ path }) => !existsSync(path)).length,
        touched: week.filter((e) => / the honeytoken /.test(e.reason ?? '')).length,
      },
      destinations: destinations(week.filter((e) => e.kind === 'decision')),
      contained: week
        .filter((e) => e.tool === 'contain')
        .slice(-10)
        .map(({ time, agent, session, project }) => ({ time, agent, session, project })),
    });
  }

  private async look(): Promise<Reply> {
    if (this.busy) return bad('A scan is already running', 409);
    this.busy = true;
    try {
      const [found] = await Promise.all([
        ask<Omit<Scan, 'time'>>(['inventory', '--json'], this.project, this.store.home),
        // Its answer is in the store, where the watch writes too.
        ask(['machine', '--json'], this.project, this.store.home),
      ]);
      this.scan = { time: new Date().toISOString(), ...found };
      return ok({ ok: true });
    } finally {
      this.busy = false;
    }
  }

  private async system(who: Identity): Promise<Reply> {
    const { store, project } = this;
    const config = await loadGuardConfig(project, store, store.home);
    const machine = loadMachineConfig(store.home);
    const size = (file: string): number | null => (existsSync(file) ? statSync(file).size : null);
    const server = teamServer(store);
    const outbox = store.outboxSize();
    return ok({
      version,
      home: store.home,
      project,
      databases: [
        { path: join(store.home, 'guard.db'), size: size(join(store.home, 'guard.db')) },
        {
          path: join(project, '.hawkeye', 'traces.db'),
          size: size(join(project, '.hawkeye', 'traces.db')),
        },
      ],
      retentionDays: machine.retentionDays,
      heartbeat: machine.heartbeatUrl !== null,
      monitor: monitorAlive(store),
      outbox,
      alerts: config.alerts.map((target) => ({
        type: target.type,
        to: place(target),
        events: target.events,
        // Only what really happened: an address nobody tried is not ready.
        tested: JSON.parse(store.get(`alert-test:${target.id}`) ?? 'null') as object | null,
      })),
      team: server
        ? { role: 'member', name: server.name, url: server.url, ...teamState(store) }
        : machines(store).length > 0
          ? {
              role: 'server',
              machines: machines(store).map(({ name, seen, version: v, mode, broken }) => ({
                name,
                seen,
                version: v,
                mode,
                broken,
              })),
            }
          : null,
      access:
        who.role === 'admin'
          ? listAccess(store).map(({ id, name, role, kind, expires }) => ({
              id,
              name,
              role,
              kind,
              expires,
            }))
          : null,
      serves: serves(store),
      model: chosenModel(project),
      suggestedRules: getDefaultConfig().guardrails.filter((rule) => rule.enabled),
    });
  }

  /** The person asked for it: this is the only request of these pages that leaves the machine. */
  private async testAlerts(): Promise<Reply> {
    const { alerts } = await loadGuardConfig(this.project, this.store, this.store.home);
    const targets = alerts.filter((t) => t.type !== 'siem');
    if (targets.length === 0) return bad('No address is configured, or it is not trusted');
    await Promise.all(
      targets.map(async (target) => {
        const time = new Date().toISOString();
        const problem = await sendAlert(target, { event: 'test', time, reason: 'It works' }).then(
          () => null,
          (error: Error) => error.message,
        );
        this.store.set(`alert-test:${target.id}`, JSON.stringify({ time, problem }));
      }),
    );
    return ok({ ok: true });
  }

  private async explain(body: Record<string, unknown>): Promise<Reply> {
    const id = String(body.id ?? '');
    if (!/^#?[\w-]{1,40}$/.test(id)) return bad('id must be a request or the number of an event');
    let found;
    try {
      found = readCase(this.store, id);
    } catch (error) {
      return bad((error as Error).message, 404);
    }
    const { name, local } = chosenModel(this.project);
    if (!local && body.cloud !== true)
      return bad(`${name} is not on this machine: accept that these facts leave it`, 409);
    const language = /^[\p{L} ]{2,30}$/u.test(String(body.language))
      ? String(body.language)
      : 'English';
    try {
      const text = await inWords(this.project, found, body.postMortem === true, language);
      return ok({ model: name, warning: DISCLAIMER, facts: found.facts, text });
    } catch (error) {
      return bad((error as Error).message, 502);
    }
  }

  private async incident(
    path: string,
    body: Record<string, unknown>,
    who: Identity,
  ): Promise<Reply> {
    const [, id = '', action = ''] =
      /^\/api\/incidents\/([0-9a-f]{8})\/(close|known|pause|continue)$/.exec(path) ?? [];
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    try {
      if (path === '/api/incidents/forget')
        forget(this.store, String(body.rule), String(body.key), who.name);
      else if (action === 'close') close(this.store, id, who.name, note);
      else if (action === 'known') accept(this.store, id, who.name, note, Number(body.days) || 90);
      else if (action)
        await pause(this.store, id, who.name, action === 'pause' ? 'SIGSTOP' : 'SIGCONT');
      else return bad('No such action', 404);
      return ok({ ok: true });
    } catch (error) {
      return bad((error as Error).message, 409);
    }
  }

  async get(path: string, query: URLSearchParams, who: Identity): Promise<Reply | null> {
    const { store } = this;
    const get = (name: string): string | undefined => query.get(name) || undefined;
    try {
      switch (path) {
        case '/api/evidence':
          return ok(readEvidence());
        case '/api/journal/verify':
          // Not the remembered answer: the person asks now.
          return ok({ ...this.verifyNow(), time: new Date().toISOString() });
        case '/api/journal/export': {
          const since = get('since');
          const until = get('until');
          const session = get('session');
          return ok(
            signedJournal(store, {
              ...(since ? { since } : {}),
              ...(until ? { until } : {}),
              ...(session ? { session } : {}),
            }),
          );
        }
        case '/api/journal/incident': {
          const minutes = Math.min(Math.max(Number(get('minutes')) || 15, 1), 24 * 60);
          return ok({ minutes, ...around(store, get('event') ?? '', minutes) });
        }
        case '/api/journal/report':
          return ok(periodReport(store, Math.min(Number(get('days')) || 7, 90)));
        case '/api/apps':
          return this.apps();
        case '/api/sentinel':
          return this.sentinel();
        case '/api/system':
          return this.system(who);
        default:
          return null;
      }
    } catch (error) {
      return bad((error as Error).message, 404);
    }
  }

  async post(path: string, body: Record<string, unknown>, who: Identity): Promise<Reply | null> {
    if (path.startsWith('/api/incidents/')) return this.incident(path, body, who);
    try {
      switch (path) {
        case '/api/apps/inspect':
          return await this.inspect(body.path);
        case '/api/apps/accept':
          return this.acceptApp(body.path, who);
        case '/api/sentinel/scan':
          return await this.look();
        case '/api/sentinel/accept':
          // Exactly what the person read, not what the machine became since.
          if (!this.scan || this.scan.time !== body.scan)
            return bad('Another scan was made since: read it first', 409);
          acceptInventory(this.store, this.scan.inventory, who.name);
          this.scan = { ...this.scan, changes: [] };
          return ok({ ok: true });
        case '/api/alerts/test':
          return await this.testAlerts();
        case '/api/explain':
          return await this.explain(body);
        default:
          return null;
      }
    } catch (error) {
      return bad((error as Error).message, 500);
    }
  }
}
