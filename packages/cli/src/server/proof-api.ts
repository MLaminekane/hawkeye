/** Journal, reports, state of this install: what a person checks after the facts. */

import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getDefaultConfig } from '../config.js';
import { sendAlert } from '../alerts.js';
import { chosenModel, DISCLAIMER, inWords, readCase } from '../commands/explain.js';
import { around, periodReport, signedJournal } from '../commands/journal.js';
import { loadGuardConfig, loadMachineConfig, version, type AlertTarget } from '../guard.js';
import { monitorAlive } from '../monitor.js';
import { teamServer, teamState } from '../team/member.js';
import { machines } from '../team/server.js';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';
import { listAccess, type Identity } from './access.js';
import type { Reply } from './guard-api.js';

const ok = (body: unknown): Reply => ({ status: 200, body });
const bad = (error: string, status = 400): Reply => ({ status, body: { error } });

const place = (target: AlertTarget): string => {
  try {
    return target.url ? new URL(target.url).host : (target.to ?? '');
  } catch {
    return 'an address that cannot be read';
  }
};

export class ProofApi {
  constructor(
    private readonly store: GuardStore,
    private readonly project: string,
    private readonly verifyNow: () => ReturnType<GuardStore['verify']>,
  ) {}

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

  async get(path: string, query: URLSearchParams, who: Identity): Promise<Reply | null> {
    const { store } = this;
    const get = (name: string): string | undefined => query.get(name) || undefined;
    try {
      switch (path) {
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
        case '/api/system':
          return this.system(who);
        default:
          return null;
      }
    } catch (error) {
      return bad((error as Error).message, 404);
    }
  }

  async post(path: string, body: Record<string, unknown>): Promise<Reply | null> {
    try {
      switch (path) {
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
