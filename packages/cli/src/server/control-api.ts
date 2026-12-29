/** What the control room, the approvals and the activity pages need, and the guardrails. */

import {
  PENDING_LIFETIME,
  type ApprovalRequest,
  type AuditEntry,
  type GuardStore,
} from '@mklamine/hawkeye-core/protection';
import { select } from '../commands/journal.js';
import { loadConfig, type GuardrailRuleSetting } from '../config.js';
import { loadGuardConfig, type ProjectGuardConfig } from '../guard.js';
import { approverNames } from '../approvers.js';
import { agentsHere, hookStates } from '../hook-config.js';
import { monitorAlive } from '../monitor.js';
import { loadPolicy } from '../policy.js';
import { honeytokens } from '../honeytokens.js';
import { coverage, nextStep, posture, roomState, type RoomFacts } from './control-room.js';
import type { Reply } from './guard-api.js';

const DAY = 24 * 60 * 60_000;
const ok = (body: unknown): Reply => ({ status: 200, body });
const words = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((v): v is string => typeof v === 'string' && v.trim() !== ''))]
    : [];
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString();

/** One request, with the time a person still has. */
interface Waiting extends ApprovalRequest {
  /** After that the request is forgotten, and the action stays refused. */
  closesAt: string;
}

export interface Guardrail {
  id: string;
  label: string;
  state: 'on' | 'off';
  builtIn: string | null;
  yours: string;
}

/** Real state of each guardrail: what works without any setting, and what a person added. */
export function guardrails(
  rules: GuardrailRuleSetting[],
  budget: ProjectGuardConfig['budget'],
): Guardrail[] {
  const on = (type: string): GuardrailRuleSetting[] =>
    rules.filter((r) => r.enabled && r.type === type);
  const size = (type: string, ...keys: string[]): number =>
    on(type).reduce(
      (total, r) => total + keys.reduce((n, key) => n + words(r.config[key]).length, 0),
      0,
    );
  const own = (n: number, what: string): string =>
    n === 0 ? 'No rule of your own.' : `${n} ${what}${n === 1 ? '' : 's'} of your own.`;
  const hosts = size('network_lock', 'allowedHosts');
  const never = size('network_lock', 'blockedHosts');
  const money = [
    budget.perSession !== null ? `$${budget.perSession} per session` : '',
    budget.perHour !== null ? `$${budget.perHour} per hour` : '',
  ].filter(Boolean);
  const stops = { deny: 'then it stops', ask: 'then a person decides', warn: 'then it only warns' }[
    budget.action
  ];
  return [
    {
      id: 'files',
      label: 'Protected files',
      state: 'on',
      builtIn: 'Keys, tokens and .env files are blocked or asked about, whatever the tool.',
      yours: own(size('file_protect', 'paths'), 'pattern'),
    },
    {
      id: 'commands',
      label: 'Dangerous commands',
      state: 'on',
      builtIn:
        'Deleting critical places, running unknown code or changing Hawkeye is blocked or asked about.',
      yours: own(size('command_block', 'patterns') + size('review_gate', 'patterns'), 'pattern'),
    },
    {
      id: 'scope',
      label: 'Project scope',
      state: 'on',
      builtIn: 'Writing outside the project counts as a risk.',
      yours: own(size('directory_scope', 'blockedDirs', 'allowedDirs'), 'folder'),
    },
    {
      id: 'network',
      label: 'Network lock',
      state: hosts + never > 0 ? 'on' : 'off',
      builtIn: 'Sending a secret out is blocked or asked about.',
      yours:
        hosts > 0
          ? `Only ${hosts} host${hosts === 1 ? '' : 's'} allowed.`
          : never > 0
            ? own(never, 'refused host')
            : 'Every host is allowed.',
    },
    {
      id: 'cost',
      label: 'Cost limit',
      state: money.length > 0 ? 'on' : 'off',
      builtIn: null,
      yours:
        money.length > 0
          ? `${money.join(', ')}, ${stops}. Works when the agent writes its usage.`
          : 'No limit: an agent can spend without end.',
    },
    {
      id: 'tokens',
      label: 'Token limit',
      state: budget.tokens !== null ? 'on' : 'off',
      builtIn: null,
      yours:
        budget.tokens !== null
          ? `${budget.tokens.toLocaleString('en-US')} per session, ${stops}.`
          : 'No limit.',
    },
  ];
}

export class ControlApi {
  private resumed: { seq: number; time: string | null } | null = null;

  constructor(
    private readonly store: GuardStore,
    private readonly project: string,
    private readonly verify: () => ReturnType<GuardStore['verify']>,
  ) {}

  /** Last time a person lifted a freeze or a stop, this week. Read again when something was added. */
  private lastResume(): string | null {
    const seq = this.store.entries({ limit: 1 })[0]?.seq ?? 0;
    if (this.resumed?.seq !== seq)
      this.resumed = {
        seq,
        time: this.store.entries({ kind: 'resume', since: ago(7), limit: 1 })[0]?.time ?? null,
      };
    return this.resumed.time;
  }

  private async facts(): Promise<RoomFacts> {
    const { store, project } = this;
    const config = await loadGuardConfig(project, store, store.home);
    return {
      frozen: store.frozen(),
      stopped: store.stops().find((s) => s.target === '*') ?? null,
      audit: this.verify(),
      settingsProblem: config.problem,
      untrusted: config.untrusted,
      failMode: config.failMode,
      hooks: hookStates(project).map(({ target, scope, guards, failsClosed, problem }) => ({
        target,
        everywhere: scope === 'user',
        guards,
        failsClosed,
        problem,
      })),
      agentsHere: agentsHere(),
      approvers: approverNames(store),
      pending: store.approvals('pending').length,
      monitor: monitorAlive(store),
      alerts: config.alerts.length,
      outboxFailing: store.outboxSize().failing,
      honeytokens: honeytokens(store).length,
      resumed: this.lastResume(),
    };
  }

  /** The most serious first. */
  private waiting(): Waiting[] {
    return this.store
      .approvals('pending')
      .map((request) => ({
        ...request,
        closesAt: new Date(Date.parse(request.created) + PENDING_LIFETIME).toISOString(),
      }))
      .sort((a, b) => b.score - a.score);
  }

  private async home(): Promise<Reply> {
    const facts = await this.facts();
    const decisions = this.store
      .entries({ limit: 200 })
      .filter((e) => /^(decision|injection|stop|resume|error)$/.test(e.kind))
      .slice(0, 10);
    return ok({
      project: this.project,
      state: roomState(facts),
      frozen: facts.frozen,
      stopped: facts.stopped,
      next: nextStep(facts),
      posture: posture(facts),
      coverage: coverage(facts),
      approvals: this.waiting(),
      decisions,
    });
  }

  private approvals(): Reply {
    const { store } = this;
    const closed = store.closedApprovals(100);
    const oldest = closed.at(-1)?.created;
    const answers = oldest
      ? select(store, { since: oldest }).filter((e) => e.kind === 'approval')
      : [];
    return ok({
      pending: this.waiting(),
      approvers: approverNames(store),
      closed: closed.map((request) => {
        const at = Date.parse(request.decidedAt ?? '');
        const said = answers.find(
          (e) => e.action === request.action && Math.abs(Date.parse(e.time) - at) < 2000,
        );
        return { ...request, entry: said?.seq ?? null, answer: said?.reason ?? null };
      }),
    });
  }

  private activity(query: URLSearchParams): Reply {
    const get = (name: string): string => (query.get(name) ?? '').trim();
    const limit = Math.min(Number(get('limit')) || 50, 200);
    const wanted = get('q').toLowerCase().split(/\s+/).filter(Boolean);
    const risk = Number(get('risk')) || 0;
    const kinds = get('kind').split(',').filter(Boolean);
    const decisions = get('decision').split(',').filter(Boolean);
    const matches = (e: AuditEntry): boolean =>
      (!get('agent') || e.agent === get('agent')) &&
      (!get('tool') || e.tool === get('tool')) &&
      (!get('session') || e.session === get('session')) &&
      (kinds.length === 0 || kinds.includes(e.kind)) &&
      (decisions.length === 0 || (e.decision !== null && decisions.includes(e.decision))) &&
      (risk === 0 || (e.score ?? 0) >= risk) &&
      (!get('rule') || e.signals.some((s) => s.id === get('rule') || s.category === get('rule'))) &&
      (wanted.length === 0 ||
        wanted.every((word) =>
          [e.action, e.reason, e.actor, e.agent, e.tool, e.project, e.session, `#${e.seq}`]
            .join(' ')
            .toLowerCase()
            .includes(word),
        ));
    const out: AuditEntry[] = [];
    let before = Number(get('before')) || undefined;
    let read = 0;
    // A rare word must not read a log of a million entries: the page says how far it looked.
    while (out.length <= limit && read < 50_000) {
      const page = this.store.entries({ limit: 5000, ...(before ? { before } : {}) });
      read += page.length;
      for (const entry of page) {
        before = entry.seq;
        if (matches(entry)) out.push(entry);
        if (out.length > limit) break;
      }
      if (page.length < 5000) break;
    }
    const recent = this.store.entries({ limit: 2000 });
    const values = (pick: (e: AuditEntry) => string | null): string[] =>
      [...new Set(recent.map(pick).filter((v): v is string => Boolean(v)))].sort().slice(0, 100);
    return ok({
      entries: out.slice(0, limit),
      more: out.length > limit,
      read,
      facets: { agents: values((e) => e.agent), tools: values((e) => e.tool) },
    });
  }

  private async guardrails(): Promise<Reply> {
    const { store, project } = this;
    const config = await loadGuardConfig(project, store, store.home);
    const own = loadConfig(project).guardrails;
    const shared = loadPolicy(project)?.rules ?? [];
    return ok({
      guardrails: guardrails([...own, ...(shared as GuardrailRuleSetting[])], config.budget),
      ownRules: own.filter((r) => r.enabled).length,
      sharedRules: shared.filter((r) => r.enabled).length,
      problem: config.problem,
      untrusted: config.untrusted,
    });
  }

  async get(path: string, query: URLSearchParams): Promise<Reply | null> {
    if (path === '/api/home') return this.home();
    if (path === '/api/approvals') return this.approvals();
    if (path === '/api/activity') return this.activity(query);
    if (path === '/api/guardrails') return this.guardrails();
    return null;
  }
}
