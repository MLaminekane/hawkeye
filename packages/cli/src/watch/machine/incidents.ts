/**
 * What the watch found, until a person says what it was. Nothing is stopped by itself: the answer
 * to an incident is always the decision of a person, and each one is written in the journal.
 */

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';
import type { Severity, Signal } from './signals.js';
import { instance, readProcesses } from './sources.js';

const execute = promisify(execFile);

export interface Incident extends Omit<Signal, 'instance'> {
  id: string;
  instances: string[];
  first: string;
  last: string;
  /** Different occurrences, not readings. */
  times: number;
  status: 'open' | 'closed';
  closed: { by: string; at: string; note: string } | null;
  /** Set while its process is paused. */
  paused: { by: string; at: string } | null;
  /** Entry of the journal. */
  entry: number;
}

/** A person said that this exact thing is normal, until a date. */
export interface Known {
  rule: string;
  key: string;
  by: string;
  at: string;
  until: string;
  note: string;
}

const KEY = 'incident:';
const KNOWN = 'machine:known';
const DAY = 24 * 60 * 60_000;
/** Of one rule at the same time. A flood of addresses must not hide the rest. */
export const MOST_OPEN = 30;
const KEEP_CLOSED = 90 * DAY;
const ORDER: Severity[] = ['critical', 'high', 'medium', 'low'];

export const incidents = (store: GuardStore): Incident[] =>
  store
    .list(KEY)
    .map(({ value }) => JSON.parse(value) as Incident)
    .sort(
      (a, b) =>
        Number(a.status === 'closed') - Number(b.status === 'closed') ||
        ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity) ||
        b.last.localeCompare(a.last),
    );

const save = (store: GuardStore, incident: Incident): void =>
  store.set(KEY + incident.id, JSON.stringify(incident));

/** Sealed: an exception written by something else than Hawkeye hides nothing. */
export function known(store: GuardStore, now = Date.now()): Known[] {
  try {
    const list = JSON.parse(store.unseal(KNOWN) ?? '[]') as Known[];
    return list.filter((k) => Date.parse(k.until) > now);
  } catch {
    return [];
  }
}

/** Writes the new ones, and says which alerts to send. */
export function raise(
  store: GuardStore,
  signals: Signal[],
  alert: (payload: Record<string, unknown>) => void = () => {},
  now = Date.now(),
): Incident[] {
  if (signals.length === 0) return [];
  const all = incidents(store);
  const exceptions = known(store, now);
  const time = new Date(now).toISOString();
  const created: Incident[] = [];
  for (const found of signals) {
    if (exceptions.some((k) => k.rule === found.rule && k.key === found.key)) continue;
    const same = all.filter((i) => i.rule === found.rule && i.key === found.key);
    const open = same.find((i) => i.status === 'open');
    if (open) {
      const again = !open.instances.includes(found.instance);
      // Every reading sees it again: once a minute is enough to say that it goes on.
      if (!again && now - Date.parse(open.last) < 60_000) continue;
      if (again) {
        open.instances = [...open.instances, found.instance].slice(-20);
        open.times++;
        open.process = found.process;
        open.title = found.title;
        open.why = found.why;
        open.facts = found.facts;
        open.paused = null;
      }
      open.last = time;
      save(store, open);
      continue;
    }
    if (same.some((i) => i.instances.includes(found.instance))) continue;
    const { instance: occurrence, ...rest } = found;
    let next = { ...rest };
    if (all.filter((i) => i.rule === found.rule && i.status === 'open').length >= MOST_OPEN) {
      const more = all.find((i) => i.rule === found.rule && i.key === '*' && i.status === 'open');
      if (more) {
        more.times++;
        more.last = time;
        save(store, more);
        continue;
      }
      next = {
        ...rest,
        key: '*',
        title: `Many more like this: ${found.title}`,
        why: `More than ${MOST_OPEN} are open. The others are counted here, not listed.`,
        facts: {},
        steps: [],
        process: null,
      };
    }
    const id = randomBytes(4).toString('hex');
    const entry = store.append({
      kind: 'machine',
      actor: 'hawkeye',
      tool: found.rule,
      action: next.title,
      reason: next.why,
      detail: { incident: id, severity: next.severity, ...next.facts },
    });
    const incident: Incident = {
      ...next,
      id,
      instances: [occurrence],
      first: time,
      last: time,
      times: 1,
      status: 'open',
      closed: null,
      paused: null,
      entry,
    };
    save(store, incident);
    all.push(incident);
    created.push(incident);
    if (next.severity === 'critical' || next.severity === 'high')
      alert({ event: 'machine', reason: next.title, action: next.why, incident: id });
  }
  return created;
}

function find(store: GuardStore, id: string): Incident {
  const raw = /^[0-9a-f]{8}$/.test(id) ? store.get(KEY + id) : null;
  if (!raw) throw new Error('No such incident');
  return JSON.parse(raw) as Incident;
}

export function close(store: GuardStore, id: string, by: string, note = ''): void {
  const incident = find(store, id);
  if (incident.status === 'closed') throw new Error('This incident is already closed');
  if (incident.paused) throw new Error('Its program is paused. Let it go on, or end it, first');
  save(store, {
    ...incident,
    status: 'closed',
    closed: { by, at: new Date().toISOString(), note: note.slice(0, 500) },
  });
  store.append({
    kind: 'machine',
    actor: by,
    tool: incident.rule,
    action: incident.title,
    reason: `Closed${note ? `: ${note}` : ''}`,
    detail: { incident: id },
  });
}

/** Says that this exact thing is normal. Nothing else of the same rule is hidden, and it ends. */
export function accept(store: GuardStore, id: string, by: string, note = '', days = 90): void {
  const incident = find(store, id);
  if (incident.key === '*') throw new Error('This one counts several: accept them one by one');
  const now = Date.now();
  const item: Known = {
    rule: incident.rule,
    key: incident.key,
    by,
    at: new Date(now).toISOString(),
    until: new Date(now + Math.min(Math.max(days, 1), 365) * DAY).toISOString(),
    note: note.slice(0, 500),
  };
  const others = known(store).filter((k) => k.rule !== item.rule || k.key !== item.key);
  store.seal(KNOWN, JSON.stringify([...others, item]));
  store.append({
    kind: 'policy',
    actor: by,
    tool: incident.rule,
    action: incident.key,
    reason: `Known on this machine until ${item.until.slice(0, 10)}${note ? `: ${note}` : ''}`,
    detail: { incident: id },
  });
  if (incident.status === 'open') close(store, id, by, 'known');
}

export function forget(store: GuardStore, rule: string, key: string, by: string): void {
  const list = known(store);
  const kept = list.filter((k) => k.rule !== rule || k.key !== key);
  if (kept.length === list.length) throw new Error('No such exception');
  store.seal(KNOWN, JSON.stringify(kept));
  store.append({
    kind: 'policy',
    actor: by,
    tool: rule,
    action: key,
    reason: 'No longer known: reported again when it is seen',
  });
}

/**
 * Stops the process without ending it, or lets it go on. Checked again just before: a process
 * number is used again, and pausing the wrong program would do harm.
 */
export async function pause(
  store: GuardStore,
  id: string,
  by: string,
  signal: 'SIGSTOP' | 'SIGCONT' = 'SIGSTOP',
): Promise<void> {
  const incident = find(store, id);
  const { process: target } = incident;
  if (!target) throw new Error('This incident is not about a program');
  if ((signal === 'SIGCONT') !== Boolean(incident.paused))
    throw new Error(incident.paused ? 'It is already paused' : 'It is not paused');
  const own = Number(store.get('monitor.pid') ?? 0);
  if ([0, 1, process.pid, process.ppid, own].includes(target.pid))
    throw new Error('Pausing this one would stop the system or Hawkeye itself');
  const { stdout } = await execute(
    'ps',
    ['-o', 'pid=,ppid=,user=,lstart=,comm=', '-p', String(target.pid)],
    { env: { ...process.env, LC_ALL: 'C' } },
  ).catch(() => ({ stdout: '' }));
  const now = readProcesses(stdout)[0];
  if (!now || instance(now) !== instance(target)) {
    if (incident.paused) save(store, { ...incident, paused: null });
    throw new Error('This program has already ended');
  }
  try {
    process.kill(target.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    throw new Error(
      `It belongs to ${now.user}. In a terminal: sudo kill -${signal === 'SIGSTOP' ? 'STOP' : 'CONT'} ${target.pid}`,
      { cause: error },
    );
  }
  const at = new Date().toISOString();
  save(store, { ...incident, paused: signal === 'SIGSTOP' ? { by, at } : null });
  store.append({
    kind: 'machine',
    actor: by,
    tool: incident.rule,
    action: `${target.path} (${target.pid})`,
    reason: signal === 'SIGSTOP' ? 'Program paused' : 'Program allowed to go on',
    detail: { incident: id },
  });
}

/** Closed ones are in the journal: the list does not grow for ever. */
export function sweepIncidents(store: GuardStore, now = Date.now()): void {
  for (const { id, status, closed } of incidents(store))
    if (status === 'closed' && now - Date.parse(closed!.at) > KEEP_CLOSED) store.forget(KEY + id);
}
