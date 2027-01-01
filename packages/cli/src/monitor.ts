/**
 * The background monitor. The hooks protect without it. It adds what a hook cannot do:
 * retry alerts, copy the audit log to another machine, notice that the hooks were removed,
 * verify the log, apply retention, and watch the machine itself (`watch/machine`).
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { GuardStore, toOcsf, toOtlpLogs } from '@mklamine/hawkeye-core/protection';
import { post, resolveHeaders, sendAlert, type AlertPayload } from './alerts.js';
import {
  loadGuardConfig,
  loadMachineConfig,
  version,
  type AlertTarget,
  type ProjectGuardConfig,
} from './guard.js';
import { coverage, covers } from './workspaces.js';
import { hookStates } from './hook-config.js';
import { serveKeys } from './key-door.js';
import { watchMachine } from './watch/machine/index.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const BATCH = 200;

const message = (error: unknown): string =>
  error instanceof Error
    ? `${error.message}${error.cause instanceof Error ? ` (${error.cause.message})` : ''}`
    : String(error);

/** Sends the alerts that are due. Returns how many were sent. */
export async function deliver(store: GuardStore): Promise<number> {
  const configs = new Map<string, Promise<ProjectGuardConfig>>();
  const find = async (sink: string): Promise<AlertTarget | undefined> => {
    const [origin] = JSON.parse(sink) as [string];
    // Targets of the organisation and the user are in every configuration.
    const project = origin.startsWith('/') || /^[A-Z]:/.test(origin) ? origin : store.home;
    if (!configs.has(project)) configs.set(project, loadGuardConfig(project, store, store.home));
    return (await configs.get(project))!.alerts.find((t) => t.id === sink);
  };
  /** A permission refused to the application shows on the page of the alerts. */
  const tried = (id: string, problem: string | null): void =>
    store.set(`alert-test:${id}`, JSON.stringify({ time: new Date().toISOString(), problem }));
  let sent = 0;
  const items = store.claimOutbox();
  await Promise.all(
    items.map(async (item) => {
      let mac: string | null = null;
      try {
        const target = await find(item.sink);
        const payload = JSON.parse(item.payload) as AlertPayload;
        mac = target?.type === 'mac' ? target.id : null;
        // A notification about the past only disturbs. The pages still have it.
        const late = mac !== null && Date.now() - Date.parse(payload.time) > HOUR;
        // The person removed this target since.
        if (target && !late) {
          await sendAlert(target, payload);
          if (mac) tried(mac, null);
          sent++;
        }
        store.sent(item.id);
      } catch (error) {
        if (mac) tried(mac, message(error));
        store.failed(item, message(error));
      }
    }),
  );
  return sent;
}

/** Why macOS did not show the last notification, or null. */
export function noticeProblem(store: GuardStore, alerts: AlertTarget[]): string | null {
  const mac = alerts.find((t) => t.type === 'mac');
  const last = mac && store.get(`alert-test:${mac.id}`);
  return last ? (JSON.parse(last) as { problem: string | null }).problem : null;
}

/** Copies new audit entries to every log platform. Each one has its own position. */
export async function forwardAudit(store: GuardStore, targets: AlertTarget[]): Promise<number> {
  let copied = 0;
  for (const target of targets.filter((t) => t.type === 'siem')) {
    const key = `siem:${target.id}`;
    try {
      for (;;) {
        const after = Number(store.get(key) ?? 0);
        const entries = store.entries({ after, ascending: true, limit: BATCH });
        if (entries.length === 0) break;
        const body =
          target.format === 'otlp'
            ? toOtlpLogs(entries, version)
            : entries.map((entry) => toOcsf(entry, version));
        await post(target.url!, JSON.stringify(body), resolveHeaders(target.headers));
        store.set(key, String(entries.at(-1)!.seq));
        store.set(`${key}:error`, '');
        copied += entries.length;
        if (entries.length < BATCH) break;
      }
    } catch (error) {
      store.set(`${key}:error`, message(error).slice(0, 300));
    }
  }
  return copied;
}

export function queueAll(
  store: GuardStore,
  targets: AlertTarget[],
  payload: Record<string, unknown>,
): void {
  for (const target of targets)
    if (
      target.type !== 'siem' &&
      (!target.events.length || target.events.includes(`${payload.event}`))
    )
      store.enqueue(target.id, { time: new Date().toISOString(), ...payload });
}

/** Warns once per problem, and again only after it was solved. */
function report(
  store: GuardStore,
  key: string,
  problem: string | null,
  send: (reason: string) => void,
): void {
  const known = store.get(key) ?? '';
  if (known === (problem ?? '')) return;
  store.set(key, problem ?? '');
  if (problem) send(problem);
}

/** Slow checks: the log itself, the hooks of recent projects, retention. */
export async function inspect(store: GuardStore): Promise<string[]> {
  const problems: string[] = [];
  const machine = loadMachineConfig(store.home);

  const audit = store.verify();
  report(store, 'monitor.audit', audit.problem, (reason) => {
    store.append({ kind: 'error', actor: 'hawkeye', reason: `Audit log: ${reason}` });
    queueAll(store, machine.alerts, { event: 'audit_broken', reason });
  });
  if (audit.problem) problems.push(`Audit log: ${audit.problem}`);

  const scope = coverage(store);
  for (const project of store.projects(Date.now() - 7 * 24 * HOUR)) {
    if (!existsSync(join(project, '.hawkeye'))) continue;
    const states = hookStates(project).filter((s) => s.guards && !s.problem);
    if (scope && !covers(scope, project)) {
      // Left out by a person, but hooks of its own can still protect it: say when they go away.
      const own = `monitor.own-hooks:${project}`;
      if (states.length > 0) store.set(own, 'yes');
      else if (!store.get(own)) continue;
    }
    const problem = states.length === 0 ? 'No agent hook is installed any more' : null;
    if (problem) problems.push(`${project}: ${problem}`);
    const { alerts } = await loadGuardConfig(project, store, store.home);
    report(store, `monitor.hooks:${project}`, problem, (reason) => {
      store.append({ kind: 'error', actor: 'hawkeye', project, reason });
      queueAll(store, alerts, { event: 'protection_off', project, reason });
    });
  }

  store.sweep();
  if (machine.retentionDays !== null) {
    const before = new Date(Date.now() - machine.retentionDays * 24 * HOUR).toISOString();
    // Entries that a log platform or the team server has not received yet stay.
    const { teamServer, teamState } = await import('./team/member.js');
    const waiting =
      machine.alerts.some((t) => t.type === 'siem' && Boolean(store.get(`siem:${t.id}:error`))) ||
      (teamServer(store) !== null && teamState(store).problem !== null);
    if (!waiting && store.entries({ ascending: true, limit: 1 })[0]?.time < before)
      store.prune(before, 'hawkeye');
  }
  return problems;
}

export interface MonitorOptions {
  signal: AbortSignal;
  /** Time between two rounds, in milliseconds. */
  every?: number;
  log?: (line: string) => void;
}

const pause = (time: number, signal: AbortSignal): Promise<unknown> =>
  sleep(time, undefined, { signal }).catch(() => {});

/** Talks to the team server, faster while somebody waits for an answer. */
async function followTeam({ signal, log = () => {} }: MonitorOptions): Promise<void> {
  const { sync } = await import('./team/member.js');
  let known = '';
  let next = 0;
  while (!signal.aborted) {
    let store: GuardStore | null = null;
    try {
      store = new GuardStore();
      if (Date.now() >= next || store.approvals('pending', 1).length > 0) {
        next = Date.now() + 5000;
        if ((await sync(store))?.busy) next = 0;
        known = '';
      }
    } catch (error) {
      // Once per problem: a server can stay away for a whole night.
      if (message(error) !== known) log((known = message(error)));
    } finally {
      store?.close();
    }
    await pause(1000, signal);
  }
}

export async function runMonitor(options: MonitorOptions): Promise<void> {
  await Promise.all([
    watch(options),
    followTeam(options),
    serveKeys(options),
    watchMachine({
      signal: options.signal,
      ...(options.log ? { log: options.log } : {}),
      alert: (store, payload) => queueAll(store, loadMachineConfig(store.home).alerts, payload),
    }),
  ]);
}

async function watch({ signal, every = 5000, log = () => {} }: MonitorOptions): Promise<void> {
  let nextInspection = 0;
  let nextPing = 0;
  while (!signal.aborted) {
    // Opened again on each round: a repaired or replaced database is picked up without a restart.
    let store: GuardStore | null = null;
    try {
      store = new GuardStore();
      const machine = loadMachineConfig(store.home);
      if (Date.now() >= nextInspection) {
        nextInspection = Date.now() + HOUR;
        for (const problem of await inspect(store)) log(problem);
      }
      await deliver(store);
      await forwardAudit(store, machine.alerts);
      store.set('monitor.beat', String(Date.now()));
      store.set('monitor.pid', String(process.pid));
      if (machine.heartbeatUrl && Date.now() >= nextPing) {
        nextPing = Date.now() + MINUTE;
        // An outside service that expects this call notices when this machine goes silent.
        await fetch(machine.heartbeatUrl, { signal: AbortSignal.timeout(5000) }).catch(
          (error: unknown) => log(`Heartbeat failed: ${message(error)}`),
        );
      }
    } catch (error) {
      log(message(error));
    } finally {
      store?.close();
    }
    await pause(every, signal);
  }
}

/** The monitor writes its time on each round, whatever started it. */
export function monitorAlive(store: GuardStore): boolean {
  return Date.now() - Number(store.get('monitor.beat') ?? 0) < MINUTE;
}
