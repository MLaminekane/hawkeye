/** What the security page needs: state of the protection, decisions, approvals and stops. */

import type {
  ApprovalScope,
  AuditKind,
  Decision,
  GuardStore,
} from '@mklamine/hawkeye-core/protection';
import { diagnose } from '../commands/control.js';
import { loadGuardConfig } from '../guard.js';
import { hookStates } from '../hook-config.js';
import { readSessions } from '../hook/sessions.js';
import { monitorAlive } from '../monitor.js';
import type { Identity } from './access.js';

export interface Reply {
  status: number;
  body: unknown;
}

const ok = (body: unknown): Reply => ({ status: 200, body });
const bad = (error: string, status = 400): Reply => ({ status, body: { error } });

const DAY = 24 * 60 * 60_000;
const VERIFY_EVERY = 60_000;

export class GuardApi {
  private verified: { at: number; result: ReturnType<GuardStore['verify']> } | null = null;

  constructor(
    private readonly store: GuardStore,
    private readonly project: string,
  ) {}

  /** Reading the whole log is slow when it is long: the page refreshes more often than needed. */
  private verify(): ReturnType<GuardStore['verify']> {
    if (!this.verified || Date.now() - this.verified.at > VERIFY_EVERY)
      this.verified = { at: Date.now(), result: this.store.verify() };
    return this.verified.result;
  }

  private async overview(query: URLSearchParams): Promise<Reply> {
    const { store, project } = this;
    const days = Math.min(Math.max(Number(query.get('days')) || 1, 1), 90);
    const since = new Date(Date.now() - days * DAY).toISOString();
    const scope = query.get('scope') === 'all' ? undefined : project;
    const config = await loadGuardConfig(project, store, store.home);
    const sessions = readSessions(project);
    return ok({
      project,
      days,
      counts: store.summary(since, scope),
      hooks: hookStates(project).map(
        ({ target, scope: where, guards, failsClosed, records, problem }) => ({
          target,
          scope: where,
          guards: guards && !problem,
          failsClosed,
          records,
          problem,
        }),
      ),
      policy: {
        failMode: config.failMode,
        problem: config.problem,
        untrusted: config.untrusted,
        alerts: config.alerts.length,
      },
      monitor: monitorAlive(store),
      audit: this.verify(),
      outbox: store.outboxSize(),
      stops: store.stops(),
      approvals: store.approvals('pending'),
      recent: store.entries({
        since,
        limit: 50,
        ...(scope ? { project: scope } : {}),
      }),
      sessions: Object.entries(sessions).map(([id, s]) => ({
        id,
        hawkeyeId: s.hawkeyeSessionId,
        objective: s.objective,
        lastActivityAt: s.lastActivityAt,
        costUsd: s.totalCostUsd,
        drift: s.driftScores.at(-1) ?? null,
      })),
    });
  }

  private audit(query: URLSearchParams): Reply {
    const decision = query.get('decision');
    const kind = query.get('kind');
    const before = Number(query.get('before'));
    return ok(
      this.store.entries({
        limit: Math.min(Number(query.get('limit')) || 100, 500),
        ...(before > 0 ? { before } : {}),
        ...(decision ? { decisions: decision.split(',') as Decision[] } : {}),
        ...(kind ? { kind: kind as AuditKind } : {}),
        ...(query.get('session') ? { session: query.get('session')! } : {}),
        ...(query.get('scope') === 'all' ? {} : { project: this.project }),
      }),
    );
  }

  async get(path: string, query: URLSearchParams): Promise<Reply | null> {
    switch (path) {
      case '/api/overview':
        return this.overview(query);
      case '/api/audit':
        return this.audit(query);
      case '/api/doctor':
        return ok(await diagnose(this.project));
      default:
        return null;
    }
  }

  /** Every change is written in the audit log with the name of the person. */
  post(path: string, body: Record<string, unknown>, who: Identity): Reply | null {
    const { store } = this;
    const approval = /^\/api\/approvals\/([0-9a-f]{8})$/.exec(path);
    if (approval) {
      const scope = body.scope ?? 'once';
      if (typeof body.approve !== 'boolean') return bad('approve must be true or false');
      if (scope !== 'once' && scope !== 'session' && scope !== 'always')
        return bad('Unknown scope');
      const done = store.decide(approval[1]!, body.approve, scope as ApprovalScope, who.name);
      return done ? ok({ ok: true }) : bad('This request was already decided or has expired', 404);
    }
    if (path === '/api/stop') {
      const target = body.target;
      if (typeof target !== 'string' || !target) return bad('target must be a session id or *');
      const reason = typeof body.reason === 'string' ? body.reason.slice(0, 300) : '';
      store.stop(target, reason || 'stopped from the dashboard', who.name);
      return ok({ ok: true });
    }
    if (path === '/api/resume') {
      if (typeof body.target !== 'string') return bad('target must be a session id or *');
      return store.resume(body.target, who.name) ? ok({ ok: true }) : bad('Not stopped', 404);
    }
    return null;
  }
}
