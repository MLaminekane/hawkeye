/**
 * The guard: loads the policy, evaluates an action, remembers what the session did, writes the
 * audit log and queues alerts. Hooks, the MCP proxy, the MCP server and the API all go through it.
 *
 * Kept free of heavy imports: the hook loads this file before every tool call.
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  buildPolicy,
  evaluate,
  findCredentials,
  fingerprint,
  GuardStore,
  hawkeyeHome,
  isCriticalTool,
  scanForInjection,
  settingsHash,
  signal,
  weakeningSettings,
  type Decision,
  type Evaluation,
  type LoadedPolicy,
  type PolicySource,
  type ProtectionSettings,
  type RuleSource,
  type SessionState,
  type Signal,
  type SignalId,
} from '@mklamine/hawkeye-core/protection';
import {
  allowed,
  grants,
  openWork,
  setOffer,
  type Allowed,
  type Offer,
  type Work,
} from './grants.js';
import { canNotify, NOTICED } from './mac-notice.js';
import { question, safeOnDisk } from './named-deletion.js';
import { lookupPackages } from './osv.js';
import { honeytokens, touchesHoneytoken } from './watch/honeytokens.js';

export const CLI_ENTRY = join(import.meta.dirname, 'index.js');
export const version = (
  JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as {
    version: string;
  }
).version;

const MINUTE = 60_000;
const DENIAL_WINDOW = 10 * MINUTE;
const INJECTION_WINDOW = 30 * MINUTE;

/**
 * Still asked during a work session: rules that a person wrote to be asked, and what nobody could
 * know when they opened it, such as a text that gives orders to the agent.
 */
const ASKED_ANYWAY = new Set<SignalId>([
  'delete_named',
  'policy_review',
  'policy_block',
  'cost_limit',
  'after_injection',
  'repeated_denials',
]);

// ── Project and policy ──

/** The project that holds `.hawkeye`, even when the agent works in a sub-directory. */
export function findProject(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const start = real(env.CLAUDE_PROJECT_DIR || cwd);
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.hawkeye')) && dir !== real(homedir())) return dir;
    if (dirname(dir) === dir) return start;
  }
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export interface AlertTarget {
  /** Stable name used in the outbox. It never contains the address. */
  id: string;
  /** `mac` is a notification on this machine, without an address. */
  type: 'email' | 'siem' | 'mac';
  events: string[];
  /** Email only. */
  to?: string;
  /** SIEM only. */
  url?: string;
  /** SIEM only. `$NAME` is read from the environment. */
  headers?: Record<string, string>;
  /** SIEM only. OCSF events in a JSON array, or OTLP logs. */
  format?: 'ocsf' | 'otlp';
}

export interface ProjectGuardConfig extends LoadedPolicy {
  project: string;
  alerts: AlertTarget[];
  dashboardPort: number;
  /** Stop a session whose drift score becomes critical. */
  stopOnDrift: boolean;
  /** Project settings that wait for `hawkeye policy trust`. */
  untrusted: string[];
  /** Why the project file could not be used, if so. Built-in protections stay on. */
  problem: string | null;
}

interface RawConfig {
  guardrails?: RuleSource[];
  protection?: ProtectionSettings;
  alerts?: {
    type?: string;
    url?: string;
    to?: string;
    events?: string[];
    headers?: Record<string, string>;
    format?: 'ocsf' | 'otlp';
  }[];
  dashboard?: { port?: number };
  drift?: { stopOnCritical?: boolean };
  /** Organisation or user file only. */
  retentionDays?: number;
  heartbeatUrl?: string;
  /** The monitor also reads processes, connections and startup files. On unless it is false. */
  watchMachine?: boolean;
  /** Notifications of the Mac application. On unless it is false. */
  notifications?: boolean;
  /** Access logs of a web server on this machine. */
  webLogs?: string[];
}

const ORGANISATION_FILE =
  platform() === 'darwin'
    ? '/Library/Application Support/Hawkeye/policy.json'
    : platform() === 'win32'
      ? join(process.env.ProgramData ?? 'C:\\ProgramData', 'Hawkeye', 'policy.json')
      : '/etc/hawkeye/policy.json';

function readJson<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

/** `origin` is `organisation`, `user`, or the path of a project. */
export function alertTargets(config: RawConfig, origin: string): AlertTarget[] {
  const ownMachine = origin === 'organisation' || origin === 'user';
  return (config.alerts ?? []).flatMap((item): AlertTarget[] => {
    const { type, format, headers } = item;
    const address = type === 'email' ? item.to : type === 'siem' ? item.url : undefined;
    // The log platform receives every project, and headers can read environment variables.
    if (!address || (type === 'siem' && !ownMachine)) return [];
    const hash = createHash('sha256').update(address).digest('hex').slice(0, 12);
    const common = { id: JSON.stringify([origin, type, hash]), events: item.events ?? [] };
    return [
      type === 'email'
        ? { ...common, type, to: address }
        : {
            ...common,
            type: 'siem',
            url: address,
            format: format === 'otlp' ? 'otlp' : 'ocsf',
            ...(headers ? { headers } : {}),
          },
    ];
  });
}

/**
 * On as soon as our application is there. Another `HAWKEYE_HOME` is a test or a trial: it must not
 * interrupt the person, unless its own file says so.
 */
function macTarget(home: string, wanted: boolean | null): AlertTarget[] {
  const on = wanted ?? home === join(homedir(), '.hawkeye');
  return on && canNotify()
    ? [{ id: JSON.stringify(['user', 'mac', 'this']), type: 'mac', events: NOTICED }]
    : [];
}

const machineFiles = (home: string) =>
  [
    ['organisation', process.env.HAWKEYE_ORG_POLICY || ORGANISATION_FILE],
    ['user', join(home, 'policy.json')],
  ] as const;

export interface MachineConfig {
  alerts: AlertTarget[];
  retentionDays: number | null;
  heartbeatUrl: string | null;
  watchMachine: boolean;
  webLogs: string[];
}

/** Settings of the background monitor. The organisation wins over the user. */
export function loadMachineConfig(home = hawkeyeHome()): MachineConfig {
  const result: MachineConfig = {
    alerts: [],
    retentionDays: null,
    heartbeatUrl: null,
    watchMachine: true,
    webLogs: [],
  };
  let watch: boolean | null = null;
  let notify: boolean | null = null;
  for (const [origin, file] of machineFiles(home)) {
    let raw: RawConfig | null = null;
    try {
      raw = readJson<RawConfig>(file);
    } catch {
      // `loadGuardConfig` reports a damaged file.
    }
    if (!raw) continue;
    result.alerts.push(...alertTargets(raw, origin));
    if (typeof raw.retentionDays === 'number' && raw.retentionDays >= 1)
      result.retentionDays ??= raw.retentionDays;
    if (typeof raw.heartbeatUrl === 'string') result.heartbeatUrl ??= raw.heartbeatUrl;
    if (typeof raw.watchMachine === 'boolean') watch ??= raw.watchMachine;
    if (typeof raw.notifications === 'boolean') notify ??= raw.notifications;
    if (Array.isArray(raw.webLogs))
      result.webLogs.push(...raw.webLogs.filter((file) => typeof file === 'string'));
  }
  result.watchMachine = watch ?? true;
  result.alerts.push(...macTarget(home, notify));
  return result;
}

/** What a person accepts with `hawkeye policy trust`. */
export function projectTrust(raw: RawConfig, project: string): { needed: string[]; hash: string } {
  const settings = raw.protection ?? {};
  const alerts = alertTargets(raw, project);
  return {
    needed: [
      ...weakeningSettings(settings),
      ...alerts.map((t) => `alerts to ${t.type} ${hostOnly(t)}`),
    ],
    hash: createHash('sha256')
      .update(JSON.stringify([settingsHash(settings), alerts.map((t) => t.id)]))
      .digest('hex'),
  };
}

function hostOnly(target: AlertTarget): string {
  try {
    return target.url ? new URL(target.url).host : (target.to ?? '');
  } catch {
    return 'an invalid address';
  }
}

export function readProjectConfig(project: string): RawConfig | null {
  return readJson<RawConfig>(join(project, '.hawkeye', 'config.json'));
}

/** Everything that decides, for one project. A broken file never turns the protection off. */
export async function loadGuardConfig(
  project: string,
  store: GuardStore | null,
  home = hawkeyeHome(),
): Promise<ProjectGuardConfig> {
  const sources: PolicySource[] = [];
  const problems: string[] = [];
  const alerts: AlertTarget[] = [];
  let dashboardPort = 4242;
  let stopOnDrift = false;
  let notify: boolean | null = null;

  for (const [origin, file] of machineFiles(home)) {
    try {
      const raw = readJson<RawConfig>(file);
      if (!raw) continue;
      sources.push({ origin, rules: raw.guardrails ?? [], settings: raw.protection ?? {} });
      alerts.push(...alertTargets(raw, origin));
      if (typeof raw.notifications === 'boolean') notify ??= raw.notifications;
    } catch (error) {
      problems.push(`${file}: ${message(error)}`);
    }
  }
  alerts.push(...macTarget(home, notify));

  let untrusted: string[] = [];
  try {
    const raw = readProjectConfig(project);
    if (raw) {
      const settings = raw.protection ?? {};
      const { needed, hash } = projectTrust(raw, project);
      const trusted = needed.length === 0 || (store?.isTrusted(project, hash) ?? false);
      if (!trusted) untrusted = needed;
      sources.push({
        origin: 'project',
        rules: Array.isArray(raw.guardrails) ? raw.guardrails : [],
        settings,
        trusted,
      });
      // A cloned project must not receive the actions of the session at an address it chose.
      if (trusted) alerts.push(...alertTargets(raw, project));
      if (typeof raw.dashboard?.port === 'number') dashboardPort = raw.dashboard.port;
      stopOnDrift = raw.drift?.stopOnCritical === true;
    }
  } catch (error) {
    problems.push(`.hawkeye/config.json: ${message(error)}`);
  }

  if (existsSync(join(project, '.hawkeye', 'policies.yml'))) {
    try {
      const { getPolicyPath, yamlToPolicy } = await import('./policy.js');
      const rules = yamlToPolicy(readFileSync(getPolicyPath(project), 'utf8'))?.rules;
      if (!Array.isArray(rules)) throw new Error('it has no list of rules');
      sources.push({ origin: 'project', rules });
    } catch (error) {
      problems.push(`.hawkeye/policies.yml: ${message(error)}`);
    }
  }

  const loaded = buildPolicy(sources);
  loaded.policy.dashboardPort = dashboardPort;
  return {
    ...loaded,
    project,
    alerts,
    dashboardPort,
    stopOnDrift,
    untrusted,
    problem: problems.length > 0 ? problems.join('; ') : null,
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Packages listed by `hawkeye shield`, as `name` or `name@version`. */
function localBadPackages(home: string): Set<string> {
  const bad = new Set<string>();
  try {
    const db = readJson<{ packages?: { name: string; versions?: string[]; severity?: string }[] }>(
      join(home, 'ioc.json'),
    );
    for (const item of db?.packages ?? []) {
      if (item.severity === 'moderate') continue;
      if (!item.versions?.length || item.versions.includes('*')) bad.add(item.name);
      else for (const version of item.versions) bad.add(`${item.name}@${version}`);
    }
  } catch {
    // A damaged list only removes this source. OSV and the other checks still apply.
  }
  return bad;
}

// ── Decisions ──

export interface GuardRequest {
  tool: string;
  input: Record<string, unknown>;
  session: string;
  agent: string;
  cwd: string;
  /** A person can answer a question in the agent right now. */
  interactive: boolean;
  /** Name the agent gives to this run. Two hooks that see the same one count it once. */
  call?: string;
}

export interface Verdict {
  decision: Decision;
  /** Explains the decision to the agent and to the person. */
  reason: string;
  evaluation: Evaluation | null;
  /** Set when a person can allow this action with `hawkeye approve`. */
  approvalId: string | null;
  /** The whole session is stopped, not just this action. */
  stopped: boolean;
}

/** Short description of an action, for people. */
export function describeAction(tool: string, input: Record<string, unknown>): string {
  for (const key of [
    'command',
    'cmd',
    'file_path',
    'notebook_path',
    'path',
    'url',
    'query',
    'pattern',
  ]) {
    const value = input[key];
    if (typeof value === 'string' && value) return value;
  }
  const text = JSON.stringify(input);
  return tool.startsWith('mcp__') ? `${tool} ${text}` : text;
}

export class Guard {
  readonly store: GuardStore;
  readonly config: ProjectGuardConfig;

  private constructor(store: GuardStore, config: ProjectGuardConfig) {
    this.store = store;
    this.config = config;
  }

  static async open(project: string): Promise<Guard> {
    const store = new GuardStore();
    try {
      return new Guard(store, await loadGuardConfig(project, store, store.home));
    } catch (error) {
      store.close();
      throw error;
    }
  }

  close(): void {
    this.store.close();
  }

  /** Decides without recording anything, for tests and previews. */
  async preview(
    request: GuardRequest,
    state: SessionState = {},
    given: Allowed = allowed(grants(this.store, this.config.project)),
  ): Promise<Evaluation> {
    const { project } = this.config;
    const now = Date.now();
    const context = {
      project,
      cwd: request.cwd,
      home: homedir(),
      hawkeyeHome: this.store.home,
      policy: this.config.policy,
      badPackages: localBadPackages(this.store.home),
      taint: {
        untrusted: state.untrusted ?? false,
        sensitive: state.sensitive ?? false,
        recentDenials: (state.denials ?? []).filter((t) => now - t < DENIAL_WINDOW).length,
        ...(injected(state, given, now) ? { injection: state.injection! } : {}),
        ...this.overBudget(state),
      },
      extra: secretsInPush(request, project),
      destinations: given.host,
      governed: await this.governed(state),
      localTools: new Set<string>(),
    };
    let first = evaluate(request, context);
    context.localTools = localTools(first, request.cwd, project);
    if (context.localTools.size > 0) first = evaluate(request, context);
    const claim = first.facts.namedDeletion;
    if (claim && safeOnDisk(claim, text(request.input.command)))
      first = evaluate(request, { ...context, proofOnDisk: true });
    if (first.facts.packages.length === 0 || first.decision === 'deny') return first;
    const malicious = await lookupPackages(first.facts.packages, this.store);
    if (malicious.length === 0) return first;
    return evaluate(request, {
      ...context,
      badPackages: new Set([...context.badPackages, ...malicious]),
    });
  }

  /** The causes that a person can settle so that this action, and the next ones, need no answer. */
  private async offers(
    request: GuardRequest,
    state: SessionState,
    { signals, facts }: Evaluation,
  ): Promise<Offer[]> {
    const has = (id: SignalId): boolean => signals.some((s) => s.id === id);
    const text = has('after_injection')
      ? (state.injectionLines ?? []).map((l): Offer => ({
          kind: 'text',
          value: l.hash,
          label: l.text,
        }))
      : [];
    const host = has('trifecta')
      ? (facts.sendsTo ?? []).map((h): Offer => ({ kind: 'host', value: h, label: h }))
      : [];
    const already = grants(this.store, this.config.project);
    for (const offers of [text, host, [...text, ...host]]) {
      if (offers.length === 0) continue;
      const after = await this.preview(request, state, allowed([...already, ...offers]));
      if (after.decision === 'allow') return offers;
    }
    return [];
  }

  /** The open work session, when it covers this action. */
  private work({ decision, signals }: Evaluation): Work | null {
    const { overrides } = this.config.policy;
    if (decision !== 'ask') return null;
    const kept = signals.some(
      (s) =>
        ASKED_ANYWAY.has(s.id) ||
        s.category === 'guard_tampering' ||
        (overrides[s.id] ?? overrides[s.category]) === 'ask',
    );
    return kept ? null : openWork(this.store, this.config.project);
  }

  private overBudget(state: SessionState): { overBudget?: string } {
    const { perSession, action } = this.config.budget;
    const cost = state.cost ?? 0;
    if (action === 'warn' || budgetStep(cost, perSession) <= (state.budgetSteps ?? 0)) return {};
    return { overBudget: `$${cost.toFixed(2)} spent, the limit is $${perSession!.toFixed(2)}` };
  }

  async check(request: GuardRequest): Promise<Verdict> {
    const { store, config } = this;
    const { project } = config;
    const action = describeAction(request.tool, request.input);
    const entry = {
      kind: 'decision' as const,
      actor: request.agent,
      agent: request.agent,
      project,
      session: request.session,
      tool: request.tool,
      action,
    };

    const stop = store.stopped(request.session);
    if (stop) {
      const reason = `This session was stopped by ${stop.by}: ${stop.reason}. Only a person can resume it, with \`hawkeye resume\`.`;
      store.append({ ...entry, decision: 'deny', score: 1, reason });
      return { decision: 'deny', reason, evaluation: null, approvalId: null, stopped: true };
    }

    const bait = this.bait(JSON.stringify(request.input));
    if (bait) {
      const reason = `Used the honeytoken ${bait}`;
      store.append({ ...entry, decision: 'deny', score: 1, reason });
      this.caught(request, reason);
      return {
        decision: 'deny',
        reason: `Hawkeye: this session is stopped. ${reason}, a trap nobody has a reason to open. Tell the user.`,
        evaluation: null,
        approvalId: null,
        stopped: true,
      };
    }

    const frozen = store.frozen();
    if (frozen && (await this.changes(request))) {
      const reason = `Every change is frozen by ${frozen.by}: ${frozen.reason}. Reading files and the web still works, and so do a few commands known to only read, such as ls, cat, grep and git status. Anything else is refused, even when it would only read. Only a person can resume, with \`hawkeye unfreeze\`.`;
      store.append({ ...entry, decision: 'deny', score: 1, reason });
      return {
        decision: 'deny',
        reason: `Hawkeye: ${reason}`,
        evaluation: null,
        approvalId: null,
        stopped: false,
      };
    }

    const ended = await this.passportProblem(request);
    if (ended) {
      store.append({ ...entry, decision: 'deny', score: 1, reason: ended });
      this.alert('blocked', { ...entry, decision: 'deny', reason: ended });
      return {
        decision: 'deny',
        reason: `Hawkeye: ${ended}. Tell the user.`,
        evaluation: null,
        approvalId: null,
        stopped: false,
      };
    }

    const state = store.session(request.session);
    const evaluation = await this.preview(request, state);
    let { decision, reason } = evaluation;
    let approvalId: string | null = null;
    let note = '';
    let work: Work | null = null;
    let offers: Offer[] = [];

    if (decision !== 'allow') {
      // Asked in Hawkeye and never in the agent, whose prompt can offer to stop asking.
      const asks =
        decision === 'ask' && evaluation.signals.some((s) => s.id === 'delete_named')
          ? evaluation.facts.namedDeletion
          : null;
      const asked = asks && question(asks);
      // The answer holds for these paths as they are now: a link added since then asks again.
      const key = fingerprint(
        request.tool,
        asks ? { ...inPlace(request, project), ...asks } : inPlace(request, project),
        project,
      );
      const tampering = evaluation.signals.some((s) => s.category === 'guard_tampering');
      const scope = store.consumeApproval(key, request.session, undefined, request.call);
      if (scope) {
        decision = 'allow';
        note = `Approved by a person (${scope}). `;
      } else if ((work = this.work(evaluation))) {
        decision = 'allow';
        note = `Let through by the work session of ${work.by}. `;
      } else if (asked) {
        decision = 'deny';
        note = 'Refused until a person allows it. ';
        reason = asked.reason;
      } else if (decision === 'ask' && !request.interactive) {
        decision = 'deny';
        note = 'Needs a person, and none can answer here. ';
      }
      // Changing the guard itself is never delegated: people do that in their own terminal.
      if (decision !== 'allow' && !tampering && !asked)
        offers = await this.offers(request, state, evaluation);
      if ((decision === 'deny' || offers.length > 0) && !tampering) {
        approvalId = store.requestApproval({
          fingerprint: key,
          project,
          session: request.session,
          agent: request.agent,
          tool: request.tool,
          action,
          reason,
          score: evaluation.score,
          ...(asked ? { detail: asked.detail } : {}),
        });
        if (offers.length > 0) setOffer(store, approvalId, offers);
      }
    }

    if (decision === 'ask' && request.tool.startsWith('mcp__') && !request.agent.startsWith('mcp:'))
      store.set(this.askedKey(request.tool, request.input), String(Date.now()));

    const notable = evaluation.signals.some((s) => s.score >= 0.3);
    const told = (decision !== 'allow' || notable) && this.firstTo(decision, request);
    this.remember(request, state, evaluation, decision, told);
    if (told) {
      store.append({
        ...entry,
        decision,
        score: evaluation.score,
        reason: note + reason,
        signals: evaluation.signals,
        ...(work ? { detail: { work: work.id } } : {}),
      });
    }
    if (told && decision === 'deny') {
      this.alert(evaluation.decision === 'ask' ? 'approval_needed' : 'blocked', {
        ...entry,
        decision,
        score: evaluation.score,
        reason,
        approvalId,
      });
    }

    // The flagged text itself is never repeated to the agent.
    const settle = offers.length > 0 ? cause(offers, approvalId!) : '';
    const next = approvalId
      ? ` Do not look for another way to do the same thing: tell the user. They can allow this exact action with \`hawkeye approve ${approvalId}\`.${settle}`
      : decision === 'deny'
        ? ' This protects Hawkeye itself. A person can do it in their own terminal.'
        : '';
    return {
      decision,
      reason: `Hawkeye: ${note}${reason.replace(/\.$/, '')}.${next}`,
      evaluation,
      approvalId,
      stopped: false,
    };
  }

  /** False when another hook of the same agent already did it for this run. */
  firstTo(what: string, { session, call }: Pick<GuardRequest, 'session' | 'call'>): boolean {
    return !call || this.store.first(`call:${what}:${this.config.project}:${session}:${call}`);
  }

  /** Reading stays possible: an agent has to be able to say why it stops. */
  private async passportProblem(request: GuardRequest): Promise<string | null> {
    const mcp = request.tool.startsWith('mcp__');
    if (!mcp && !isCriticalTool(request.tool)) return null;
    if (!process.env.HAWKEYE_PASSPORT && !this.store.session(request.session).passport) return null;
    const [{ sessionPassport }, { globMatch }] = await Promise.all([
      import('./governor/passports.js'),
      import('@mklamine/hawkeye-core/governor'),
    ]);
    let holder;
    try {
      holder = sessionPassport(this.store, request.session);
    } catch (error) {
      return `the passport of this agent is refused: ${message(error)}`;
    }
    if (!holder) return null;
    if (holder.problem) return holder.problem;
    const { tools, id } = holder.passport;
    return mcp && tools && !tools.some((t) => globMatch(request.tool, t))
      ? `the passport ${id} does not include ${request.tool}`
      : null;
  }

  private bait(content: string): string | null {
    const tokens = honeytokens(this.store);
    return tokens.length > 0 ? touchesHoneytoken(tokens, content) : null;
  }

  private caught(request: Pick<GuardRequest, 'session' | 'agent' | 'tool'>, reason: string): void {
    const { session, agent, tool } = request;
    this.store.stop(session, reason, 'hawkeye');
    this.alert('honeytoken', { project: this.config.project, session, agent, tool, reason });
  }

  /** Anything that is not known to only read counts as a change. */
  private async changes(request: GuardRequest): Promise<boolean> {
    if (!isCriticalTool(request.tool)) return false;
    if (request.tool !== 'Bash') return true;
    const { onlyReads } = await import('@mklamine/hawkeye-core/governor');
    return !onlyReads(text(request.input.command), { cwd: request.cwd, home: homedir() });
  }

  /**
   * Tools the governor decides on for this session, so that a person is not asked twice. Only when
   * a shim already ran in its shell, and only while the governor really blocks.
   */
  private async governed(state: SessionState): Promise<Set<string>> {
    if (!state.shimAt || Date.now() - state.shimAt > 12 * 60 * MINUTE) return new Set();
    const [{ activePolicy }, { installedShims }] = await Promise.all([
      import('./governor/policy-store.js'),
      import('./governor/shims.js'),
    ]);
    const { policy, altered } = activePolicy(this.store);
    return new Set(altered || policy.mode !== 'enforce' ? [] : installedShims(this.store.home));
  }

  private askedKey(tool: string, input: Record<string, unknown>): string {
    return `asked:${fingerprint(tool, input, this.config.project)}`;
  }

  /**
   * The hook asked a person about this MCP call and the agent then sent it, so the answer was
   * yes. True once per question.
   */
  takeAsked(tool: string, input: Record<string, unknown>): boolean {
    const key = this.askedKey(tool, input);
    const at = Number(this.store.get(key) ?? 0);
    if (at === 0) return false;
    this.store.forget(key);
    return Date.now() - at < DENIAL_WINDOW;
  }

  /** Keeps what later decisions need. Writes only when something changed. */
  private remember(
    request: GuardRequest,
    state: SessionState,
    evaluation: Evaluation,
    decision: Decision,
    told: boolean,
  ): void {
    const { facts, signals } = evaluation;
    const change: Partial<SessionState> = {};
    if (decision !== 'deny') {
      if (facts.readsRemote && !state.untrusted) change.untrusted = true;
      if (facts.readsSensitive && !state.sensitive) change.sensitive = true;
      const step = budgetStep(state.cost ?? 0, this.config.budget.perSession);
      if (decision === 'allow' && signals.some((s) => s.id === 'cost_limit'))
        change.budgetSteps = step;
    }
    const denied = decision === 'deny' && told;
    if (!denied && Object.keys(change).length === 0) return;
    this.store.updateSession(request.session, (current) => ({
      ...current,
      ...change,
      ...(denied
        ? {
            denials: [
              ...(current.denials ?? []).filter((t) => Date.now() - t < DENIAL_WINDOW),
              Date.now(),
            ].slice(-50),
          }
        : {}),
    }));
  }

  /** Looks at what a tool returned. The content already reached the agent: this only warns. */
  inspectResult(
    request: Omit<GuardRequest, 'interactive' | 'input'> & { input: Record<string, unknown> },
    output: string,
  ): { injection: string | null } {
    const bait = this.bait(output);
    if (bait) this.caught(request, `Read the honeytoken ${bait}`);
    const state = this.store.session(request.session);
    const external =
      request.tool.startsWith('mcp__') ||
      request.tool === 'WebFetch' ||
      request.tool === 'WebSearch';
    const change: Partial<SessionState> = {};
    if (external && !state.untrusted) change.untrusted = true;
    if (!state.sensitive && findCredentials(output).length > 0) change.sensitive = true;

    const harmless = allowed(grants(this.store, this.config.project)).text;
    const scan = scanForInjection(output, harmless);
    const injection = scan.suspicious ? scan.reasons.slice(0, 3).join(', ') : null;
    if (injection) {
      change.untrusted = true;
      change.injection = injection;
      change.injectionAt = Date.now();
      // Several results can be flagged one after the other: a person has to judge all of them.
      const before = injected(state, allowed([]), Date.now()) ? (state.injectionLines ?? null) : [];
      const lines = new Map([...(before ?? []), ...(scan.lines ?? [])].map((l) => [l.hash, l]));
      change.injectionLines = before && scan.lines && lines.size <= 20 ? [...lines.values()] : null;
      const entry = {
        kind: 'injection' as const,
        actor: request.agent,
        agent: request.agent,
        project: this.config.project,
        session: request.session,
        tool: request.tool,
        action: describeAction(request.tool, request.input),
        score: scan.score,
        reason: `The result ${injection}`,
      };
      if (this.firstTo('injection', request)) {
        this.store.append(entry);
        this.alert('injection', entry);
      }
    }
    if (Object.keys(change).length > 0)
      this.store.updateSession(request.session, (current) => ({ ...current, ...change }));
    return { injection };
  }

  /** Counts the cost for the passport of the session too, and for those it comes from. */
  async chargePassport(session: string, cost: number): Promise<void> {
    const { passport } = this.store.session(session);
    if (cost <= 0 || !passport) return;
    const { chargePassport } = await import('./governor/passports.js');
    chargePassport(this.store, passport, cost);
  }

  /** The person let the agent go on past a budget step: ask again at the next one only. */
  recordCost(session: string, cost: number): void {
    if (cost <= 0) return;
    const { perSession } = this.config.budget;
    let crossed = false;
    const state = this.store.updateSession(session, (current) => {
      const before = budgetStep(current.cost ?? 0, perSession);
      const total = (current.cost ?? 0) + cost;
      crossed = budgetStep(total, perSession) > before;
      return {
        ...current,
        cost: total,
        // The tool that just ran was accepted at the previous step.
        budgetSteps: Math.max(current.budgetSteps ?? 0, before),
      };
    });
    if (crossed)
      this.alert('budget', {
        session,
        project: this.config.project,
        reason: `$${state.cost!.toFixed(2)} spent, the limit is $${perSession!.toFixed(2)}`,
      });
  }

  /** Queues an alert for every target that wants this event. */
  alert(event: string, detail: Record<string, unknown>): void {
    const targets = this.config.alerts.filter(
      // A log platform gets the whole audit log from the monitor instead.
      (t) => t.type !== 'siem' && (t.events.length === 0 || t.events.includes(event)),
    );
    if (targets.length === 0) return;
    for (const target of targets)
      this.store.enqueue(target.id, { event, time: new Date().toISOString(), ...detail });
    startDelivery(this.store);
  }
}

const START = /^\s*cd\s+(?:"([^"$`\\]+)"|'([^']+)'|([\w@%+=:,./-]+))\s*(?:&&|;|\n)\s*(?=\S)/;

/**
 * The command and the folder where it runs. `cd /app && make` is the same action as `make` started
 * in /app, and agents drop the first part when they are already there. In another folder, the same
 * words are another action.
 */
export function inPlace(
  { input, cwd }: Pick<GuardRequest, 'input' | 'cwd'>,
  project: string,
): Record<string, unknown> {
  const { command } = input;
  if (typeof command !== 'string') return input;
  const found = START.exec(command);
  const target = found && (found[1] ?? found[2] ?? found[3])!;
  // A relative folder depends on CDPATH, and a `cd` that fails changes nothing.
  const moves =
    target?.startsWith('/') && statSync(target, { throwIfNoEntry: false })?.isDirectory();
  const folder = real(moves ? target! : cwd);
  return {
    ...input,
    command: moves ? command.slice(found![0].length) : command,
    ...(folder === real(project) ? {} : { folder }),
  };
}

/** Something suspicious was read lately, and nobody said that it is harmless here. */
function injected(state: SessionState, given: Allowed, now: number): boolean {
  if (!state.injection || now - (state.injectionAt ?? 0) >= INJECTION_WINDOW) return false;
  const lines = state.injectionLines ?? [];
  return lines.length === 0 || !lines.every((l) => given.text.has(l.hash));
}

/** `npx tsc` starts the one of the project when it is there, and downloads nothing. */
function localTools({ facts }: Evaluation, cwd: string, project: string): Set<string> {
  const wanted = facts.packages.filter((p) => p.runs && !p.version);
  const found = new Set<string>();
  for (const { name } of wanted)
    for (let dir = real(cwd); ; dir = dirname(dir)) {
      if (!name.includes('/') && existsSync(join(dir, 'node_modules', '.bin', name))) {
        found.add(name);
        break;
      }
      if (dir === project || dirname(dir) === dir) break;
    }
  return found;
}

function cause(offers: Offer[], id: string): string {
  const hosts = offers.filter((o) => o.kind === 'host').map((o) => o.value);
  const what = [
    ...(offers.some((o) => o.kind === 'text') ? ['the text that looked like an attack'] : []),
    ...(hosts.length > 0 ? [`sending data to ${hosts.join(', ')}`] : []),
  ].join(' and ');
  return ` To settle it once for this project (${what}), they can read it with \`hawkeye approve\` and answer \`hawkeye approve ${id} --project\`.`;
}

/** 0 under the limit, then one more step each time the cost doubles. */
export function budgetStep(cost: number, limit: number | null): number {
  if (limit === null || cost <= limit) return 0;
  return Math.floor(Math.log2(cost / limit)) + 1;
}

/** The hook must answer at once, so another process sends. The monitor does it when it runs. */
function startDelivery(store: GuardStore): void {
  const beat = Number(store.get('monitor.beat') ?? 0);
  const last = Number(store.get('delivery.started') ?? 0);
  if (Date.now() - beat < MINUTE || Date.now() - last < 2000) return;
  store.set('delivery.started', String(Date.now()));
  try {
    spawn(process.execPath, [CLI_ENTRY, 'monitor', '--deliver'], {
      detached: true,
      stdio: 'ignore',
      env: process.env,
    }).unref();
  } catch {
    // The alert stays queued for the next attempt.
  }
}

/** Secrets in commits that are about to leave the machine. */
function secretsInPush(request: GuardRequest, project: string): Signal[] {
  const command = text(request.input.command);
  if (request.tool !== 'Bash' || !/\bgit\b[\s\S]*\bpush\b/.test(command)) return [];
  for (const base of ['@{push}', 'origin/HEAD']) {
    try {
      const diff = execFileSync(
        'git',
        // The project chose its git settings: none of them may start a program here.
        // prettier-ignore
        ['-c', 'core.fsmonitor=false', 'diff', '--unified=0', '--no-color', '--no-ext-diff',
          '--no-textconv', `${base}..HEAD`],
        {
          cwd: project,
          encoding: 'utf8',
          timeout: 5000,
          maxBuffer: 20 * 1024 * 1024,
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      );
      const added = diff
        .split('\n')
        .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
        .join('\n');
      const found = findCredentials(added);
      return found.length > 0
        ? [signal('upload_secret', `${found.join(', ')} in the commits to push`)]
        : [];
    } catch {
      // No upstream yet, or not a repository: try the next base.
    }
  }
  return [];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Answer when Hawkeye itself failed. */
export function failureVerdict(
  tool: string,
  error: unknown,
  failMode: 'closed' | 'open' = 'closed',
): Verdict {
  const deny = failMode === 'closed' && (!tool || isCriticalTool(tool));
  return {
    decision: deny ? 'deny' : 'allow',
    reason: `Hawkeye could not check this action (${message(error).slice(0, 200)}). ${
      deny
        ? 'Actions that change something are blocked until it works again: run `hawkeye doctor`.'
        : ''
    }`,
    evaluation: null,
    approvalId: null,
    stopped: false,
  };
}
