/**
 * What a person allows beyond one exact action: a text judged harmless, a place this project may
 * send to, or a work session. Always for one project, always with an end, sealed, and written in
 * the journal. Loaded by the hook before every tool call: nothing heavy here.
 */

import { randomBytes } from 'node:crypto';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';

/** `text`: a line that looks like an injection and is not. `host`: a place to send data to. */
export interface Offer {
  kind: 'text' | 'host';
  /** Hash of the line, or name of the host. */
  value: string;
  /** What the person reads. */
  label: string;
}

export interface Grant extends Offer {
  id: string;
  project: string;
  by: string;
  at: string;
  until: string;
}

const GRANTS = 'grants';
const OFFER = 'offer:';
const DAY = 24 * 60 * 60_000;
export const GRANT_DAYS = 30;
const MOST_DAYS = 365;

/** A list changed behind our back allows nothing. */
export function grants(store: GuardStore, project?: string, now = Date.now()): Grant[] {
  try {
    return (JSON.parse(store.unseal(GRANTS) ?? '[]') as Grant[]).filter(
      (g) => Date.parse(g.until) > now && (project === undefined || g.project === project),
    );
  } catch {
    return [];
  }
}

export interface Allowed {
  text: Set<string>;
  host: Set<string>;
}

export function allowed(list: Offer[]): Allowed {
  const of = (kind: Offer['kind']): Set<string> =>
    new Set(list.filter((g) => g.kind === kind).map((g) => g.value));
  return { text: of('text'), host: of('host') };
}

export function give(
  store: GuardStore,
  project: string,
  offers: Offer[],
  by: string,
  days = GRANT_DAYS,
  now = Date.now(),
): Grant[] {
  const until = new Date(now + Math.min(Math.max(days, 1), MOST_DAYS) * DAY).toISOString();
  const given = offers.map(({ kind, value, label }): Grant => ({
    id: randomBytes(4).toString('hex'),
    kind,
    value,
    label,
    project,
    by,
    at: new Date(now).toISOString(),
    until,
  }));
  const others = grants(store, undefined, now).filter(
    (g) => !given.some((n) => n.project === g.project && n.kind === g.kind && n.value === g.value),
  );
  store.seal(GRANTS, JSON.stringify([...others, ...given]));
  for (const { id, kind, label } of given)
    store.append({
      kind: 'policy',
      actor: by,
      project,
      tool: 'grant',
      action: label,
      reason:
        kind === 'text'
          ? `This line is harmless in this project, until ${until.slice(0, 10)}`
          : `This project may send data to this host, until ${until.slice(0, 10)}`,
      detail: { grant: id },
    });
  return given;
}

export function takeBack(store: GuardStore, id: string, by: string): boolean {
  const list = grants(store);
  const found = list.find((g) => g.id === id);
  if (!found) return false;
  store.seal(GRANTS, JSON.stringify(list.filter((g) => g !== found)));
  store.append({
    kind: 'policy',
    actor: by,
    project: found.project,
    tool: 'grant',
    action: found.label,
    reason: 'No longer allowed',
    detail: { grant: id },
  });
  return true;
}

// ── What a request can offer ──

export function setOffer(store: GuardStore, request: string, offers: Offer[]): void {
  store.set(OFFER + request, JSON.stringify({ at: Date.now(), offers }));
}

export function offerOf(store: GuardStore, request: string): Offer[] {
  try {
    const raw = store.get(OFFER + request);
    return raw ? (JSON.parse(raw) as { offers: Offer[] }).offers : [];
  } catch {
    return [];
  }
}

/** Allows the cause and not only the action. `null` when the request is closed or offers nothing. */
export function acceptOffer(
  store: GuardStore,
  request: string,
  by: string,
  days = GRANT_DAYS,
): Grant[] | null {
  const offers = offerOf(store, request);
  if (offers.length === 0) return null;
  const pending = store.approvals('pending', 1000);
  const open = pending.find((r) => r.id === request);
  if (!open) return null;
  const given = give(store, open.project, offers, by, days);
  // The same cause often stopped several actions: one answer closes them all. None keeps a yes in
  // reserve, which could serve after a real attack.
  const same = (o: Offer): boolean => offers.some((g) => g.kind === o.kind && g.value === o.value);
  for (const { id, project } of pending) {
    const asked = project === open.project ? offerOf(store, id) : [];
    if (asked.length === 0 || !asked.every(same)) continue;
    store.settle(id, 'used', by);
    store.forget(OFFER + id);
  }
  return given;
}

// ── Work session ──

/** A person said: for this time, in this project, do not ask me. What is refused stays refused. */
export interface Work {
  id: string;
  project: string;
  by: string;
  why: string;
  from: string;
  until: string;
}

const WORK = 'work:';
export const MOST_HOURS = 8;

export function openWork(store: GuardStore, project: string, now = Date.now()): Work | null {
  try {
    const work = JSON.parse(store.unseal(WORK + project) ?? 'null') as Work | null;
    return work && Date.parse(work.until) > now ? work : null;
  } catch {
    return null;
  }
}

/** The last one, open or not, for its report. */
export function lastWork(store: GuardStore, project: string): Work | null {
  try {
    return JSON.parse(store.unseal(WORK + project) ?? 'null') as Work | null;
  } catch {
    return null;
  }
}

export function startWork(
  store: GuardStore,
  project: string,
  by: string,
  hours: number,
  why: string,
  now = Date.now(),
): Work {
  if (!(hours > 0 && hours <= MOST_HOURS))
    throw new Error(`A work session lasts ${MOST_HOURS} hours at most`);
  if (openWork(store, project, now)) throw new Error('A work session is already open here');
  const work: Work = {
    id: randomBytes(4).toString('hex'),
    project,
    by,
    why: why.slice(0, 300),
    from: new Date(now).toISOString(),
    until: new Date(now + hours * 60 * 60_000).toISOString(),
  };
  store.seal(WORK + project, JSON.stringify(work));
  store.append({
    kind: 'policy',
    actor: by,
    project,
    tool: 'work',
    action: `Work session until ${work.until}`,
    reason: work.why || 'No reason given',
    detail: { work: work.id },
  });
  return work;
}

export function endWork(store: GuardStore, project: string, by: string): Work | null {
  const work = openWork(store, project);
  if (!work) return null;
  const ended = { ...work, until: new Date().toISOString() };
  store.seal(WORK + project, JSON.stringify(ended));
  store.append({
    kind: 'policy',
    actor: by,
    project,
    tool: 'work',
    action: 'Work session closed',
    reason: `Opened by ${work.by}`,
    detail: { work: work.id },
  });
  return ended;
}
