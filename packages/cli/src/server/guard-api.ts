/** What the security page needs: state of the protection, decisions, approvals and stops. */

import { answerProblem, approverNames } from '../governor/approvers.js';
import { activePolicy } from '../governor/policy-store.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Storage } from '@mklamine/hawkeye-core';
import type {
  ApprovalScope,
  AuditKind,
  Decision,
  GuardStore,
} from '@mklamine/hawkeye-core/protection';
import { diagnose, findSessionId } from '../commands/control.js';
import { loadGuardConfig } from '../guard.js';
import { acceptOffer } from '../grants.js';
import { hookStates } from '../hook-config.js';
import { acceptTools } from '../mcp-proxy.js';
import { INACTIVITY_MS, readSessions } from '../hook/sessions.js';
import { monitorAlive } from '../monitor.js';
import type { Identity } from './access.js';
import { workingSession } from './working.js';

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
    private readonly storage: Pick<Storage, 'getSession'>,
  ) {}

  /**
   * Reading the whole log is slow when it is long: the page refreshes more often than needed.
   * `now` is for a person who asks. Every page then gives that answer, not an older one.
   */
  verify(now = false): ReturnType<GuardStore['verify']> {
    if (now || !this.verified || Date.now() - this.verified.at > VERIFY_EVERY)
      this.verified = { at: Date.now(), result: this.store.verify() };
    return this.verified.result;
  }

  private async overview(query: URLSearchParams): Promise<Reply> {
    const { store, project } = this;
    const days = Math.min(Math.max(Number(query.get('days')) || 1, 1), 90);
    const since = new Date(Date.now() - days * DAY).toISOString();
    const { machines } = await import('../team/server.js');
    const team = machines(store);
    const scope = query.get('scope') === 'all' || team.length > 0 ? undefined : project;
    const config = await loadGuardConfig(project, store, store.home);
    const sessions = readSessions(project);
    return ok({
      project,
      days,
      team: team.map(({ name, seen, mode, broken }) => ({ name, seen, mode, broken })),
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
      frozen: store.frozen(),
      approvals: store.approvals('pending'),
      recent: store.entries({
        since,
        notable: true,
        limit: 30,
        ...(scope ? { project: scope } : {}),
      }),
      sessions: Object.entries(sessions)
        .filter(([, s]) => Date.now() - Date.parse(s.lastActivityAt) < INACTIVITY_MS)
        .map(([id, s]) => {
          const row = this.storage.getSession(s.hawkeyeSessionId);
          return workingSession(id, s, row.ok ? row.value : null);
        }),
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
        // The folder of a team server has no agent: only the other machines do.
        ...(query.get('scope') === 'all' || this.store.list('team:machine:').length > 0
          ? {}
          : { project: this.project }),
      }),
    );
  }

  /** Which local servers go through the proxy, and the tools it knows. */
  private mcp(): Reply {
    const file = join(this.project, '.mcp.json');
    let servers: { name: string; kind: 'proxied' | 'direct' | 'remote' }[] = [];
    let problem: string | null = null;
    try {
      const raw = existsSync(file)
        ? (JSON.parse(readFileSync(file, 'utf8')) as {
            mcpServers?: Record<string, { command?: string; args?: string[]; url?: string }>;
          })
        : {};
      servers = Object.entries(raw.mcpServers ?? {}).map(([name, server]) => ({
        name,
        kind: server.url
          ? 'remote'
          : [server.command, ...(server.args ?? [])].includes('mcp-proxy')
            ? 'proxied'
            : 'direct',
      }));
    } catch {
      problem = '.mcp.json is damaged';
    }
    return ok({
      servers,
      problem,
      tools: this.store
        .mcpTools()
        .map(({ server, tool, status, detail, time }) => ({ server, tool, status, detail, time })),
    });
  }

  async get(path: string, query: URLSearchParams): Promise<Reply | null> {
    switch (path) {
      case '/api/overview':
        return this.overview(query);
      case '/api/audit':
        return this.audit(query);
      case '/api/mcp':
        return this.mcp();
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
      if (scope === 'project' && body.approve)
        return acceptOffer(store, approval[1]!, who.name)
          ? ok({ ok: true })
          : bad('This request has no cause to settle, or it is closed', 404);
      if (scope !== 'once' && scope !== 'session' && scope !== 'always')
        return bad('Unknown scope');
      const { detail } = store.approval(approval[1]!) ?? {};
      if (detail && body.approve) {
        const elsewhere = answerProblem(store, activePolicy(store).policy);
        if (elsewhere) return bad(elsewhere, 403);
        const names = approverNames(store, activePolicy(store).policy);
        if (names.length > 0 && !names.includes(who.name))
          return bad(`${who.name} is not one of the approvers: ${names.join(', ')}`, 403);
        if (detail.confirm && body.confirm !== detail.confirm)
          return bad(`Type ${detail.confirm} to allow this action`);
      }
      // Kept with the answer, so that the history says why.
      const note = typeof body.note === 'string' ? body.note.trim().slice(0, 300) : '';
      const done = store.decide(
        approval[1]!,
        body.approve,
        scope as ApprovalScope,
        who.name,
        note ? `: ${note}` : '',
      );
      return done ? ok({ ok: true }) : bad('This request was already decided or has expired', 404);
    }
    if (path === '/api/freeze') {
      const reason = typeof body.reason === 'string' ? body.reason.slice(0, 300) : '';
      store.freeze(reason || 'frozen from the dashboard', who.name);
      return ok({ ok: true });
    }
    if (path === '/api/unfreeze') {
      const names = approverNames(store, activePolicy(store).policy);
      if (names.length > 0 && !names.includes(who.name))
        return bad(`${who.name} is not one of the approvers: ${names.join(', ')}`, 403);
      return store.unfreeze(who.name) ? ok({ ok: true }) : bad('Nothing is frozen', 404);
    }
    if (path === '/api/stop') {
      const target = body.target;
      if (typeof target !== 'string' || !target) return bad('target must be a session id or *');
      let session = target;
      try {
        if (target !== '*') session = findSessionId(this.project, target);
      } catch {
        return bad('This session is not active', 404);
      }
      const reason = typeof body.reason === 'string' ? body.reason.slice(0, 300) : '';
      store.stop(session, reason || 'stopped from the dashboard', who.name);
      return ok({ ok: true });
    }
    if (path === '/api/mcp/accept') {
      const { server, tool } = body;
      if (typeof server !== 'string' || typeof tool !== 'string')
        return bad('server and tool are needed');
      return acceptTools(store, server, who.name, tool).length > 0
        ? ok({ ok: true })
        : bad('Nothing to accept', 404);
    }
    if (path === '/api/resume') {
      if (typeof body.target !== 'string') return bad('target must be a session id or *');
      return store.resume(body.target, who.name) ? ok({ ok: true }) : bad('Not stopped', 404);
    }
    return null;
  }
}
