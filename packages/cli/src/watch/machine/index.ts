/**
 * The watch of the machine: reads it again and again while the monitor runs, and writes when it did
 * not. Reads only. It never stops, changes or removes anything.
 */

import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadMachineConfig } from '../../guard.js';
import { hookStates } from '../../hook-config.js';
import { Apps, appSignals, type AppTraffic } from './apps.js';
import { incidents, raise, sweepIncidents } from './incidents.js';
import {
  AGENTS,
  agentSignal,
  agentUses,
  checkPrograms,
  programSignal,
  systemGuards,
  type AgentUse,
  type Judged,
  type SystemGuard,
} from './programs.js';
import { callers, detect, type Caller, type Seen, type Signal } from './signals.js';
import {
  connections,
  instance,
  localHosts,
  logins,
  processes,
  startup,
  type Login,
  type Process,
  type Source,
} from './sources.js';
import { codeSource, Updates } from './updates.js';
import { WebLogs } from './web.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const EVERY = 10_000;
/** Longer than that without a reading is a hole, said as such. */
const HOLE = MINUTE;
const STARTUP_EVERY = MINUTE;
const PROGRAMS_EVERY = 5 * MINUTE;
const LOGINS_EVERY = 2 * MINUTE;
const APPS_EVERY = 15 * MINUTE;
const LOGIN_WINDOW = 10;

export interface Hole {
  from: string;
  to: string;
  /** `off`: the monitor did not run. `asleep`: the same one was suspended, usually with the computer. */
  why: 'off' | 'asleep';
}

interface Continuity {
  pid: number;
  first: string;
  last: string;
}

export interface Findings {
  time: string;
  programs: Judged[];
  agents: AgentUse[];
  guards: SystemGuard[] | null;
  /** Whether macOS showed who may record the screen or read the keyboard. */
  rights: boolean;
}

const read = <T>(store: GuardStore, key: string): T | null => {
  try {
    return JSON.parse(store.get(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
};

/** Remembers that the machine was read now, and the time when it was not. */
export function beat(store: GuardStore, now = Date.now(), pid = process.pid): Hole | null {
  const before = read<Continuity>(store, 'machine:watch');
  const time = new Date(now).toISOString();
  store.set('machine:watch', JSON.stringify({ pid, first: before?.first ?? time, last: time }));
  if (!before || now - Date.parse(before.last) <= HOLE) return null;
  const hole: Hole = { from: before.last, to: time, why: before.pid === pid ? 'asleep' : 'off' };
  const holes = (read<Hole[]>(store, 'machine:holes') ?? []).filter(
    (h) => now - Date.parse(h.to) < 7 * DAY,
  );
  store.set('machine:holes', JSON.stringify([...holes, hole].slice(-200)));
  // A computer that sleeps runs nothing. A monitor that was off is a time nobody can answer for.
  if (hole.why === 'off')
    store.append({
      kind: 'machine',
      actor: 'hawkeye',
      tool: 'watch',
      action: 'The machine was not watched',
      reason: `From ${hole.from} to ${hole.to}. What happened and ended meanwhile is not known.`,
    });
  return hole;
}

export interface WatchState {
  running: boolean;
  first: string | null;
  last: string | null;
  /** Share of the last 24 hours, or since the first reading, that was watched. `null`: never. */
  watched: number | null;
  since: string | null;
  holes: Hole[];
}

export function watchState(store: GuardStore, now = Date.now()): WatchState {
  const state = read<Continuity>(store, 'machine:watch');
  if (!state)
    return { running: false, first: null, last: null, watched: null, since: null, holes: [] };
  const last = Date.parse(state.last);
  const running = now - last <= HOLE;
  const holes = [
    ...(read<Hole[]>(store, 'machine:holes') ?? []),
    ...(running
      ? []
      : [{ from: state.last, to: new Date(now).toISOString(), why: 'off' as const }]),
  ];
  const since = Math.max(Date.parse(state.first), now - DAY);
  // The time when the computer slept is not counted, neither as watched nor as missed.
  let missed = 0;
  let slept = 0;
  for (const { from, to, why } of holes) {
    const time = Math.max(0, Math.min(Date.parse(to), now) - Math.max(Date.parse(from), since));
    if (why === 'off') missed += time;
    else slept += time;
  }
  const total = now - since - slept;
  return {
    running,
    first: state.first,
    last: state.last,
    watched: total > 0 ? Math.max(0, 1 - missed / total) : 1,
    since: new Date(since).toISOString(),
    holes: holes.reverse(),
  };
}

const isChecked = (folder: string): boolean =>
  hookStates(folder).some((s) => s.guards && !s.problem);

/** Programs and agents, with the signals of the suspicious ones. */
export async function findPrograms(
  list: Process[],
  outside: Set<string>,
): Promise<{ findings: Findings; signals: Signal[] }> {
  const [{ programs, rights }, agents, guards] = await Promise.all([
    checkPrograms(list, outside),
    agentUses(list, isChecked),
    systemGuards(),
  ]);
  return {
    findings: { time: new Date().toISOString(), programs, agents, guards, rights },
    signals: [
      ...programs.filter((p) => p.verdict === 'suspicious').map(programSignal),
      ...agents
        .filter((a) => a.verdict === 'suspicious')
        .map((a) => agentSignal(a, list.find((p) => p.pid === a.pid)?.path ?? a.name)),
    ],
  };
}

export interface WatcherOptions {
  webLogs?: string[];
  /** Only a test changes it, to use this machine as if it were another one. */
  isLocal?: (host: string) => boolean;
  apps?: Apps;
  updates?: Updates;
}

/** One reading after the other, with what must be remembered between two of them. */
export class Watcher {
  private readonly web = new WebLogs();
  private readonly due = { startup: 0, programs: 0, logins: 0, apps: 0 };
  private readonly sources = new Map<string, Source>();
  private recent: Login[] = [];
  private readonly met = new Set<string>();
  private readonly apps: Apps;
  private readonly updates: Updates;

  constructor(private readonly options: WatcherOptions = {}) {
    this.apps = options.apps ?? new Apps();
    this.updates = options.updates ?? new Updates();
  }

  async look(
    seen: Seen,
    webLogs = this.options.webLogs ?? [],
  ): Promise<{
    signals: Signal[];
    seen: Seen;
    sources: Source[];
    callers: Caller[] | null;
    findings: Findings | null;
    /** `undefined`: it was not the time to read them. */
    apps: AppTraffic[] | null | undefined;
  }> {
    const now = Date.now();
    const isLocal = this.options.isLocal ?? localHosts();
    const running = await processes();
    const net = await connections();
    const isDue = (what: keyof typeof this.due, every: number): boolean => {
      if (now < this.due[what]) return false;
      this.due[what] = now + every;
      return true;
    };
    const files = isDue('startup', STARTUP_EVERY) ? await startup() : null;
    const doors = isDue('logins', LOGINS_EVERY) ? await logins(LOGIN_WINDOW) : null;
    if (doors?.data) this.recent = doors.data;
    const site = this.web.read(webLogs);
    const traffic = isDue('apps', APPS_EVERY) ? await this.apps.read(now) : null;
    for (const reading of [running, net, files, doors, site, traffic])
      if (reading) this.sources.set(reading.source.id, reading.source);

    const snapshot = {
      processes: running.data,
      connections: net.data,
      startup: files?.data ?? null,
      logins: this.recent,
    };
    const found = detect(snapshot, seen, isLocal);
    const outside = callers(snapshot, isLocal);
    // An agent that somebody starts, or a program that calls out for the first time, does not wait.
    const fresh = [
      ...(running.data ?? []).filter((p) => AGENTS.test(p.name)).map(instance),
      ...(outside ?? []).map((c) => c.path),
    ].filter((key) => !this.met.has(key));
    if (this.met.size > 10_000) this.met.clear();
    for (const key of fresh) this.met.add(key);
    if (fresh.length > 0) this.due.programs = 0;
    const checked =
      running.data && isDue('programs', PROGRAMS_EVERY)
        ? await findPrograms(running.data, new Set((outside ?? []).map((c) => c.path)))
        : null;
    return {
      signals: [
        ...found.signals,
        ...this.web.window.signals(now),
        ...(checked?.signals ?? []),
        ...appSignals(traffic?.data ?? []),
      ],
      seen: found.seen,
      sources: [...this.sources.values()],
      callers: outside,
      findings: checked?.findings ?? null,
      apps: traffic ? traffic.data : undefined,
    };
  }

  /** One reading, written in the store. Not a watch: nothing is said about the time before. */
  async check(
    store: GuardStore,
    alert: (payload: Record<string, unknown>) => void,
    watching = false,
  ): Promise<void> {
    const seen = read<Seen>(store, 'machine:seen') ?? { ports: null, startup: null };
    const result = await this.look(seen, loadMachineConfig(store.home).webLogs);
    raise(store, result.signals, alert);
    store.set('machine:sources', JSON.stringify(result.sources));
    store.set('machine:callers', JSON.stringify(result.callers));
    if (result.findings) store.set('machine:findings', JSON.stringify(result.findings));
    if (result.apps !== undefined) store.set('machine:apps', JSON.stringify(result.apps));
    // Only the watch remembers what is usual.
    if (watching) store.set('machine:seen', JSON.stringify(result.seen));
  }

  stop(): void {
    this.updates.stop();
  }

  /** One reading of a watch that goes on. */
  async round(store: GuardStore, alert: (payload: Record<string, unknown>) => void): Promise<void> {
    await this.check(store, alert, true);
    raise(store, this.updates.step(store), alert);
    beat(store);
  }
}

/** What the page and the command show. */
export function machineReport(store: GuardStore) {
  const sources = read<Source[]>(store, 'machine:sources');
  return {
    watch: watchState(store),
    sources: sources && [...sources, codeSource(store)],
    callers: read<Caller[]>(store, 'machine:callers'),
    findings: read<Findings>(store, 'machine:findings'),
    apps: read<AppTraffic[]>(store, 'machine:apps'),
    incidents: incidents(store),
  };
}

export interface WatchOptions {
  signal: AbortSignal;
  every?: number;
  log?: (line: string) => void;
  alert: (store: GuardStore, payload: Record<string, unknown>) => void;
}

export async function watchMachine({
  signal,
  every = EVERY,
  log = () => {},
  alert,
}: WatchOptions): Promise<void> {
  const watcher = new Watcher();
  let nextSweep = 0;
  let known = '';
  while (!signal.aborted) {
    let store: GuardStore | null = null;
    try {
      store = new GuardStore();
      const open = store;
      if (loadMachineConfig(store.home).watchMachine)
        await watcher.round(store, (payload) => alert(open, payload));
      if (Date.now() >= nextSweep) {
        nextSweep = Date.now() + 60 * MINUTE;
        sweepIncidents(store);
      }
      known = '';
    } catch (error) {
      // Once per problem: the same one can last a whole night.
      const text = error instanceof Error ? error.message : String(error);
      if (text !== known) log(`Machine watch: ${(known = text)}`);
    } finally {
      store?.close();
    }
    await sleep(every, undefined, { signal }).catch(() => {});
  }
  watcher.stop();
}
