/** What the control room, the approvals, the activity, the agents and the policy pages need. */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  EFFECTS,
  GOVERNED_TOOLS,
  type Effect,
  type GovernorPolicy,
} from '@mklamine/hawkeye-core/governor';
import {
  PENDING_LIFETIME,
  type ApprovalRequest,
  type AuditEntry,
  type GuardStore,
} from '@mklamine/hawkeye-core/protection';
import { select } from '../commands/journal.js';
import { loadConfig, type GuardrailRuleSetting } from '../config.js';
import { loadGuardConfig, type ProjectGuardConfig } from '../guard.js';
import { approverNames, approvers, checkCode, teamApprovers } from '../governor/approvers.js';
import {
  issuePassport,
  listPassports,
  passportCost,
  revokePassport,
} from '../governor/passports.js';
import { activate, activePolicy, hashOf, policyHistory } from '../governor/policy-store.js';
import { installedShims, realBinary } from '../governor/shims.js';
import { openBundle, parsePolicy, signerNames, type Bundle } from '../governor/signed.js';
import { governedRuns, simulate } from '../governor/simulate.js';
import { POLICY_TEMPLATE } from '../governor/template.js';
import { offerOf, openWork, type Offer } from '../grants.js';
import { hookStates } from '../hook-config.js';
import { monitorAlive } from '../monitor.js';
import { loadPolicy } from '../policy.js';
import { teamServer, teamState } from '../team/member.js';
import { machines } from '../team/server.js';
import { incidents } from '../watch/machine/incidents.js';
import { watchState } from '../watch/machine/index.js';
import { honeytokens } from '../watch/honeytokens.js';
import { acceptedInventory } from '../watch/inventory.js';
import type { Identity } from './access.js';
import {
  autonomy,
  coverage,
  nextStep,
  posture,
  roomState,
  setup,
  type RoomFacts,
} from './control-room.js';
import { readEvidence } from './evidence.js';
import type { Reply } from './guard-api.js';

const DAY = 24 * 60 * 60_000;
const ok = (body: unknown): Reply => ({ status: 200, body });
const bad = (error: string, status = 400): Reply => ({ status, body: { error } });
const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';
const words = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((v): v is string => typeof v === 'string' && v.trim() !== ''))]
    : [];
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString();
const field = (entry: AuditEntry, name: string): unknown => entry.detail?.[name];

interface Week {
  seq: number;
  at: number;
  contained: RoomFacts['contained'];
  admission: RoomFacts['admission'];
  wouldHold: number;
  resumed: string | null;
}

/** One request, with the time a person still has. */
export interface Waiting extends ApprovalRequest {
  /** Until then the command itself waits, and goes on by itself after a yes. */
  waitsUntil: string | null;
  /** After that the request is forgotten, and the action stays refused. */
  closesAt: string;
  /** Causes that one answer settles for the whole project. */
  offers: Offer[];
}

/** Commands the governor holds, and hosts of a contained session, wait. A hook answers at once. */
export function withDeadline(
  request: ApprovalRequest,
  policy: GovernorPolicy,
  offers: Offer[] = [],
): Waiting {
  const created = Date.parse(request.created);
  const waits =
    (request.detail !== null && !request.detail.retry && !request.session.startsWith('cluster:')) ||
    request.tool === 'network';
  return {
    ...request,
    waitsUntil: waits
      ? new Date(created + policy.approvals.waitSeconds * 1000).toISOString()
      : null,
    closesAt: new Date(created + PENDING_LIFETIME).toISOString(),
    offers,
  };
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
  private week: Week | null = null;

  constructor(
    private readonly store: GuardStore,
    private readonly project: string,
    private readonly verify: () => ReturnType<GuardStore['verify']>,
  ) {}

  /** Once people are registered, a click that lowers the protection needs their code. */
  private prove(who: Identity, code: unknown): string | null {
    const { store } = this;
    const local = approvers(store).map((a) => a.name);
    const names = local.length > 0 ? local : teamApprovers(store);
    if (names.length > 0 && !names.includes(who.name))
      return `${who.name} is not one of the approvers: ${names.join(', ')}`;
    if (local.length === 0) return null;
    if (typeof code !== 'string' || !code) return 'Type your approval code';
    try {
      checkCode(store, who.name, code);
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  }

  /** The last seven days, counted again only when something was added. */
  private lastWeek(): Week {
    const seq = this.store.entries({ limit: 1 })[0]?.seq ?? 0;
    if (this.week && this.week.seq === seq && Date.now() - this.week.at < 60_000) return this.week;
    const week: Week = {
      seq,
      at: Date.now(),
      contained: { count: 0, last: null, supported: process.platform === 'darwin' },
      admission: { count: 0, last: null },
      wouldHold: 0,
      resumed: null,
    };
    for (const entry of select(this.store, { since: ago(7) })) {
      if (entry.tool === 'contain') {
        week.contained.count++;
        week.contained.last = entry.time;
      }
      if (entry.kind === 'decision' && entry.project?.startsWith('cluster:')) {
        week.admission.count++;
        week.admission.last = entry.time;
      }
      if (entry.kind === 'decision' && ['approve', 'deny'].includes(String(field(entry, 'would'))))
        week.wouldHold++;
      if (entry.kind === 'resume') week.resumed = entry.time;
    }
    this.week = week;
    return week;
  }

  private async facts(): Promise<RoomFacts> {
    const { store, project } = this;
    const { policy, version, altered } = activePolicy(store);
    const config = await loadGuardConfig(project, store, store.home);
    const week = this.lastWeek();
    const followed = machines(store);
    const server = teamServer(store);
    const state = server ? teamState(store) : null;
    const watch = watchState(store);
    return {
      frozen: store.frozen(),
      stopped: store.stops().find((s) => s.target === '*') ?? null,
      audit: this.verify(),
      settingsProblem: config.problem,
      untrusted: config.untrusted,
      failMode: config.failMode,
      hooks: hookStates(project).map(({ target, guards, failsClosed, problem }) => ({
        target,
        guards,
        failsClosed,
        problem,
      })),
      shims: installedShims(store.home).map((tool) => ({ tool, found: realBinary(tool) !== null })),
      policy: {
        mode: policy.mode,
        version: version?.number ?? null,
        by: version?.by ?? null,
        time: version?.time ?? null,
        signedBy: version?.signedBy ?? null,
        altered,
        twoPeople: policy.approvals.twoPeople,
      },
      approvers: approverNames(store, policy),
      pending: store.approvals('pending').length,
      work: openWork(store, project),
      contained: week.contained,
      admission: week.admission,
      team:
        followed.length > 0
          ? {
              role: 'server',
              machines: followed.length,
              broken: followed.filter((m) => m.broken).map((m) => m.name),
              last:
                followed
                  .map((m) => m.seen)
                  .sort()
                  .at(-1) ?? null,
            }
          : server && state
            ? { role: 'member', name: server.name, last: state.at, problem: state.problem }
            : null,
      monitor: monitorAlive(store),
      machine: {
        watching: watch.running,
        watched: watch.watched,
        open: incidents(store)
          .filter((i) => i.status === 'open')
          .map(({ title, severity }) => ({
            title,
            urgent: severity === 'critical' || severity === 'high',
          })),
      },
      alerts: config.alerts.length,
      outboxFailing: store.outboxSize().failing,
      honeytokens: honeytokens(store).length,
      inventoryAccepted: acceptedInventory(store) !== null,
      wouldHold: week.wouldHold,
      resumed: week.resumed,
    };
  }

  private waiting(): Waiting[] {
    const { policy } = activePolicy(this.store);
    return this.store
      .approvals('pending')
      .map((request) => withDeadline(request, policy, offerOf(this.store, request.id)))
      .sort((a, b) => urgency(a) - urgency(b) || b.score - a.score);
  }

  private async home(): Promise<Reply> {
    const facts = await this.facts();
    const decisions = this.store
      .entries({ limit: 200 })
      .filter((e) => /^(decision|injection|stop|resume|team|error|machine)$/.test(e.kind))
      .slice(0, 10);
    return ok({
      project: this.project,
      state: roomState(facts),
      frozen: facts.frozen,
      stopped: facts.stopped,
      next: nextStep(facts),
      posture: posture(facts),
      coverage: coverage(facts),
      lastContact: facts.team?.last ?? null,
      approvals: this.waiting(),
      decisions,
      proofs: readEvidence(),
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
      approvers: approverNames(store, activePolicy(store).policy),
      from: activePolicy(store).policy.approvals.from,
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
      (!get('rule') ||
        field(e, 'source') === get('rule') ||
        e.signals.some((s) => s.id === get('rule') || s.category === get('rule'))) &&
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

  private async agents(): Promise<Reply> {
    const { store, project } = this;
    const { policy } = activePolicy(store);
    const { budget } = await loadGuardConfig(project, store, store.home);
    const seen = new Map<
      string,
      { last: string; allowed: number; asked: number; refused: number; changes: number }
    >();
    const sessions = new Map<string, Set<string>>();
    for (const e of select(store, { since: ago(30) })) {
      if (!e.agent) continue;
      const row = seen.get(e.agent) ?? { last: '', allowed: 0, asked: 0, refused: 0, changes: 0 };
      row.last = e.time;
      if (e.kind === 'result') row.changes++;
      if (e.kind === 'decision')
        row[({ allow: 'allowed', ask: 'asked', deny: 'refused' } as const)[e.decision ?? 'deny']]++;
      seen.set(e.agent, row);
      if (e.session) sessions.set(e.agent, (sessions.get(e.agent) ?? new Set()).add(e.session));
    }
    let passports: ReturnType<typeof listPassports> = [];
    let passportsProblem: string | null = null;
    try {
      passports = listPassports(store);
    } catch (error) {
      // A changed or missing one: say it, rather than show a shorter list.
      passportsProblem = (error as Error).message;
    }
    return ok({
      passportsProblem,
      agents: [...seen]
        .map(([name, row]) => ({
          name,
          ...row,
          sessions: sessions.get(name)?.size ?? 0,
          autonomy: autonomy(policy, name),
          limits: policy.agents[name] ?? null,
        }))
        .sort((a, b) => b.last.localeCompare(a.last)),
      passports: passports.map(({ passport, chain, problem }) => ({
        ...passport,
        problem,
        revoked: chain.at(-1)?.revoked ?? null,
        chain: chain.map((c) => ({ id: c.passport.id, agent: c.passport.agent })),
        spent: passportCost(store, passport.id),
        autonomy: autonomy(policy, passport.agent, passport),
      })),
      passportsRequired: policy.passports === 'required',
      budget: {
        ...budget,
        changesPerHour: policy.changesPerHour,
        uploadMB: policy.contain.uploadMB,
      },
      choices: {
        tools: GOVERNED_TOOLS,
        environments: Object.keys(policy.environments),
        effects: EFFECTS,
      },
      needsCode: approvers(store).length > 0,
    });
  }

  private async policy(): Promise<Reply> {
    const { store, project } = this;
    const { policy, version, altered } = activePolicy(store);
    const path = join(project, 'hawkeye.yaml');
    let file: string | null = null;
    try {
      if (existsSync(path)) file = readFileSync(path, 'utf8').slice(0, 200_000);
    } catch {
      // A folder, or a file of somebody else: the same as no file.
    }
    const config = await loadGuardConfig(project, store, store.home);
    const own = loadConfig(project).guardrails;
    const shared = loadPolicy(project)?.rules ?? [];
    return ok({
      setup: setup(await this.facts()),
      active: version && {
        number: version.number,
        time: version.time,
        by: version.by,
        hash: version.hash,
        signedBy: version.signedBy,
        restores: version.restores ?? null,
        source: version.source,
      },
      altered,
      mode: policy.mode,
      environments: policy.environments,
      defaults: policy.defaults,
      rules: policy.rules,
      approvals: policy.approvals,
      limits: policy.agents,
      changesPerHour: policy.changesPerHour,
      passports: policy.passports,
      file: file === null ? null : { source: file, same: hashOf(file) === version?.hash },
      template: POLICY_TEMPLATE,
      signers: signerNames(store),
      versions: policyHistory(store).map((v) => ({
        number: v.number,
        time: v.time,
        by: v.by,
        mode: v.policy.mode,
        hash: v.hash,
        signedBy: v.signedBy,
        restores: v.restores ?? null,
      })),
      guardrails: guardrails([...own, ...(shared as GuardrailRuleSetting[])], config.budget),
      ownRules: own.filter((r) => r.enabled).length,
      sharedRules: shared.filter((r) => r.enabled).length,
      problem: config.problem,
      untrusted: config.untrusted,
      shims: installedShims(store.home),
      needsCode: approvers(store).length > 0,
    });
  }

  /** Text of a policy as a person pasted it. A signed file is JSON, and its signature is checked. */
  private async read(source: string): Promise<{
    source: string;
    signedBy: string | null;
    policy: GovernorPolicy;
    warnings: string[];
  }> {
    const signed = source.trimStart().startsWith('{');
    const opened = signed
      ? openBundle(this.store, JSON.parse(source) as Partial<Bundle>)
      : { source, signedBy: null };
    return { ...opened, ...(await parsePolicy(opened.source)) };
  }

  private async check(body: Record<string, unknown>): Promise<Reply> {
    const source = typeof body.source === 'string' ? body.source : '';
    const days = Math.min(Math.max(Number(body.days) || 30, 1), 90);
    try {
      const { policy, warnings, signedBy } = await this.read(source);
      const runs = governedRuns(this.store, ago(days));
      const results = simulate(runs, activePolicy(this.store).policy, policy);
      const count = (decision: string): number =>
        results.filter((r) => r.after === decision).length;
      const signers = signerNames(this.store);
      return ok({
        valid: true,
        mode: policy.mode,
        warnings,
        signedBy,
        needsSignature: signers.length > 0 && !signedBy ? signers : null,
        days,
        impact: {
          total: results.length,
          allowed: count('allow'),
          asked: count('approve'),
          refused: count('deny'),
          changed: results.filter((r) => r.after !== r.before).slice(-50),
        },
      });
    } catch (error) {
      return ok({ valid: false, problem: (error as Error).message });
    }
  }

  private async apply(body: Record<string, unknown>, who: Identity): Promise<Reply> {
    const { store } = this;
    const source = typeof body.source === 'string' ? body.source : '';
    const now = activePolicy(store).version?.number ?? null;
    if ((body.base ?? null) !== now)
      return bad('Another policy was applied since this page was opened. Read it first', 409);
    let read;
    try {
      read = await this.read(source);
    } catch (error) {
      return bad((error as Error).message);
    }
    const signers = signerNames(store);
    if (signers.length > 0 && !read.signedBy)
      return bad(`This machine only accepts policies signed by ${signers.join(', ')}`, 403);
    const problem = this.prove(who, body.code);
    if (problem) return bad(problem, 403);
    const { number } = activate(store, {
      by: who.name,
      source: read.source,
      policy: read.policy,
      signedBy: read.signedBy,
    });
    return ok({ version: number });
  }

  private restore(body: Record<string, unknown>, who: Identity): Reply {
    const { store } = this;
    const wanted = policyHistory(store).find((v) => v.number === body.version);
    if (!wanted) return bad('No such version', 404);
    if (activePolicy(store).version?.number === wanted.number)
      return bad('This version is already in force');
    const signers = signerNames(store);
    if (signers.length > 0 && !wanted.signedBy)
      return bad(`This version is not signed. This machine needs ${signers.join(', ')}`, 403);
    const problem = this.prove(who, body.code);
    if (problem) return bad(problem, 403);
    const { source, policy, signedBy } = wanted;
    const { number } = activate(store, {
      by: who.name,
      source,
      policy,
      signedBy,
      restores: wanted.number,
    });
    return ok({ version: number });
  }

  private issue(body: Record<string, unknown>, who: Identity): Reply {
    const agent = text(body.agent, 60);
    if (!/^[\w.@-]+$/.test(agent))
      return bad('Name the agent, with letters, digits, and . _ @ - only');
    if (!text(body.mandate, 500)) return bad('Say what the agent is sent to do');
    // An empty list would mean no right at all: a person who chose nothing must choose.
    const rights = {
      tools: words(body.tools),
      environments: words(body.environments),
      effects: words(body.effects) as Effect[],
    };
    for (const [name, value] of Object.entries(rights))
      if (value.length === 0) return bad(`Choose at least one of the ${name}`);
    const budget = Number(body.budget);
    if (!(budget > 0)) return bad('Give a budget, in dollars');
    const problem = this.prove(who, body.code);
    if (problem) return bad(problem, 403);
    try {
      const { token, signed } = issuePassport(this.store, {
        agent,
        owner: who.name,
        mandate: text(body.mandate, 500),
        ...rights,
        budget,
        ...(text(body.model, 80) ? { model: text(body.model, 80) } : {}),
        hours: Number(body.hours),
      });
      return ok({ token, id: signed.passport.id, expires: signed.passport.expires });
    } catch (error) {
      return bad((error as Error).message);
    }
  }

  async get(path: string, query: URLSearchParams): Promise<Reply | null> {
    if (path === '/api/home') return this.home();
    if (path === '/api/approvals') return this.approvals();
    if (path === '/api/activity') return this.activity(query);
    if (path === '/api/agents') return this.agents();
    if (path === '/api/policy') return this.policy();
    const version = /^\/api\/policy\/versions\/(\d{1,9})$/.exec(path);
    if (version) {
      const found = policyHistory(this.store).find((v) => v.number === Number(version[1]));
      return found ? ok({ source: found.source }) : bad('No such version', 404);
    }
    return null;
  }

  async post(path: string, body: Record<string, unknown>, who: Identity): Promise<Reply | null> {
    if (path === '/api/policy/check') return this.check(body);
    if (path === '/api/policy/apply') return this.apply(body, who);
    if (path === '/api/policy/restore') return this.restore(body, who);
    if (path === '/api/passports') return this.issue(body, who);
    const revoked = /^\/api\/passports\/([0-9a-f]{8})\/revoke$/.exec(path);
    if (revoked) {
      try {
        return ok({ ended: revokePassport(this.store, revoked[1]!, who.name) });
      } catch (error) {
        return bad((error as Error).message, 404);
      }
    }
    return null;
  }
}

/** First what still waits and ends soonest, then the rest. */
const urgency = ({ waitsUntil }: Waiting): number => {
  const left = waitsUntil ? Date.parse(waitsUntil) - Date.now() : 0;
  return left > 0 ? left : Infinity;
};
