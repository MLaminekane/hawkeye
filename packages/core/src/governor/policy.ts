/**
 * The governor policy: `hawkeye.yaml`, read, checked and applied.
 *
 * `govern` is pure. Same command, same place, same policy: same answer.
 */

import { globMatch } from './args.js';
import { passportLimits, type Passport } from './passport.js';
import {
  DEFAULT_GOVERNOR_POLICY,
  EFFECTS,
  type AgentLimits,
  type Classification,
  type Effect,
  type GovernorDecision,
  type GovernorPolicy,
  type GovernorRule,
  type Target,
} from './types.js';

// ── Where ──

/** Facts that can only make the place look more dangerous, because the caller names them freely. */
const RAISE_ONLY = new Set(['resource', 'database', 'directory', 'branch']);

export function resolveTarget(
  policy: GovernorPolicy,
  facts: Record<string, string>,
  resources: string[] = [],
): Target {
  const names = Object.keys(policy.environments);
  const all: [string, string][] = [
    ...Object.entries(facts),
    ...resources.map((r): [string, string] => ['resource', r.slice(r.indexOf('/') + 1)]),
  ];
  let best = Infinity;
  let raise = Infinity;
  for (const [name, value] of all) {
    const env = environmentOf(policy, name, value);
    if (!env) continue;
    const rank = names.indexOf(env.name);
    if (RAISE_ONLY.has(name) && !env.exact) raise = Math.min(raise, rank);
    else best = Math.min(best, rank);
  }
  const fallback = names.indexOf(policy.unmatchedEnvironment);
  const assumed = best === Infinity && raise > fallback;
  const rank = Math.min(best === Infinity ? fallback : best, raise);
  return { environment: names[rank] ?? policy.unmatchedEnvironment, assumed, facts };
}

/** The longest pattern wins, so `*preprod*` beats `*prod*`. */
function environmentOf(
  policy: GovernorPolicy,
  fact: string,
  value: string,
): { name: string; exact: boolean } | null {
  let found: { name: string; exact: boolean } | null = null;
  let length = 0;
  for (const [name, patterns] of Object.entries(policy.environments))
    for (const pattern of patterns) {
      // A pattern with a slash was written for a path. Others only look at its last two parts.
      const path = fact === 'directory' && pattern.includes('/');
      const seen = fact === 'directory' && !path ? value.split(/[\\/]/).slice(-2).join('/') : value;
      if (pattern.length > length && globMatch(seen, pattern)) {
        found = { name, exact: path };
        length = pattern.length;
      }
    }
  return found;
}

// ── What the policy says ──

export interface GovernorRequest {
  classification: Classification;
  target: Target;
  agent: string;
  /** Changes let through for this agent, and for everyone, in the last hour. */
  recentChanges?: { agent: number; all: number };
  frozen?: { by: string; reason: string } | null;
  /** Account, server or host this agent never changed before, when it already worked elsewhere. */
  newPlace?: string | null;
  /** Passport of the agent, `null` when it has none. Left out where passports do not exist. */
  passport?: Passport | null;
}

export interface GovernorVerdict {
  decision: GovernorDecision;
  /** Rule that decided, for example `rule "no friday deploys"` or `default for destructive`. */
  source: string;
  reason: string;
  /** Two different people must agree. */
  twoPeople: boolean;
}

/** Effects that always need a person. No policy can remove this. */
export const ALWAYS_APPROVED: readonly Effect[] = ['destructive', 'exposure', 'unknown'];

const WORDS: Record<Effect, string> = {
  read: 'only reads',
  write: 'changes something',
  destructive: 'can lose data or stop a service',
  exposure: 'can open access, reveal a secret or hide what happens',
  unknown: 'is not a command the governor knows',
};

export function govern(policy: GovernorPolicy, request: GovernorRequest): GovernorVerdict {
  const { classification, target, agent, recentChanges, frozen } = request;
  const { effect, tool } = classification;
  const place = target.assumed ? `${target.environment} (assumed)` : target.environment;
  const what = `\`${`${tool} ${classification.verb}`.trim()}\` ${WORDS[effect]} in ${place}`;
  const details = classification.reasons.length > 0 ? `: ${classification.reasons.join('; ')}` : '';
  const verdict = (
    decision: GovernorDecision,
    source: string,
    reason = what + details,
  ): GovernorVerdict => ({
    decision,
    source,
    reason,
    twoPeople:
      decision === 'approve' &&
      ALWAYS_APPROVED.includes(effect) &&
      policy.approvals.twoPeople.includes(target.environment),
  });

  if (frozen && effect !== 'read')
    return verdict('deny', 'freeze', `every change is frozen by ${frozen.by}: ${frozen.reason}`);

  const { passport } = request;
  if (passport === null && policy.passports === 'required' && effect !== 'read')
    return verdict('deny', 'passports', `${agent} has no passport, and the policy requires one`);

  const limits = Object.entries(policy.agents).find(([name]) => globMatch(agent, name))?.[1];
  const all: [string, AgentLimits][] = [
    ...(limits ? [[`limits of ${agent}`, limits] as [string, AgentLimits]] : []),
    ...(passport
      ? [[`passport ${passport.id}`, passportLimits(passport, tool)] as [string, AgentLimits]]
      : []),
  ];
  for (const [source, limits] of all) {
    const outside =
      limits.tools && !limits.tools.includes(tool)
        ? `use ${tool}`
        : limits.environments && !limits.environments.includes(target.environment)
          ? `work in ${place}`
          : limits.effects && !limits.effects.includes(effect)
            ? `run a command that ${WORDS[effect]}`
            : null;
    if (outside) return verdict('deny', source, `${agent} is not allowed to ${outside}`);
  }
  if (effect !== 'read' && recentChanges) {
    if (limits?.changesPerHour !== undefined && recentChanges.agent >= limits.changesPerHour)
      return verdict(
        'deny',
        `limits of ${agent}`,
        `${agent} already made ${recentChanges.agent} changes in one hour`,
      );
    if (policy.changesPerHour !== null && recentChanges.all >= policy.changesPerHour)
      return verdict(
        'deny',
        'changesPerHour',
        `agents already made ${recentChanges.all} changes in one hour`,
      );
  }

  const rule = policy.rules.find((r) => matches(r, request));
  const fallback = policy.defaults[effect];
  let decision = rule
    ? rule.decision
    : typeof fallback === 'string'
      ? fallback
      : (fallback[target.environment] ?? 'approve');
  // The file is refused when it says this. Kept here too, so a mistake elsewhere changes nothing.
  if (decision === 'allow' && ALWAYS_APPROVED.includes(effect)) decision = 'approve';
  // A stolen or mistaken credential often shows itself this way.
  if (decision === 'allow' && effect !== 'read' && request.newPlace)
    return verdict(
      'approve',
      'first time here',
      `${agent} never changed anything in ${request.newPlace} before. ${what}`,
    );
  return verdict(decision, rule ? `rule "${rule.name}"` : `default for ${effect}`);
}

function matches(rule: GovernorRule, { classification, target, agent }: GovernorRequest): boolean {
  const some = (patterns: string[] | undefined, values: string[]): boolean =>
    !patterns || patterns.some((p) => values.some((v) => globMatch(v, p)));
  return (
    (!rule.tools || rule.tools.includes(classification.tool)) &&
    (!rule.effects || rule.effects.includes(classification.effect)) &&
    (!rule.environments || rule.environments.includes(target.environment)) &&
    some(rule.agents, [agent]) &&
    some(rule.verbs, [classification.verb]) &&
    // An `allow` must cover every resource of the command, anything else at least one.
    (rule.decision === 'allow' && rule.resources
      ? classification.resources.length > 0 &&
        classification.resources.every((v) => some(rule.resources, [v]))
      : some(rule.resources, classification.resources))
  );
}

// ── Reading the file ──

export interface PolicyReading {
  policy: GovernorPolicy;
  /** The file is refused when there is one. */
  errors: string[];
  warnings: string[];
}

const DECISIONS: readonly GovernorDecision[] = ['allow', 'approve', 'deny'];

/** Checks every value: a typo in a policy must be an error, never a silent default. */
export function readGovernorPolicy(raw: unknown): PolicyReading {
  const policy = structuredClone(DEFAULT_GOVERNOR_POLICY);
  const errors: string[] = [];
  const warnings: string[] = [];
  const isMap = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

  const fields = (value: unknown, path: string, known: string[]): Record<string, unknown> => {
    if (value === undefined || value === null) return {};
    if (!isMap(value)) {
      errors.push(`${path || 'the file'} must be a list of names and values`);
      return {};
    }
    for (const key of Object.keys(value))
      if (!known.includes(key))
        errors.push(
          `${path ? `${path}.` : ''}${key} is not a setting (known: ${known.join(', ')})`,
        );
    return value;
  };
  const strings = (
    value: unknown,
    path: string,
    allowed?: readonly string[],
  ): string[] | undefined => {
    if (value === undefined) return undefined;
    if (
      !Array.isArray(value) ||
      value.some((v) => typeof v !== 'string' && typeof v !== 'number')
    ) {
      errors.push(`${path} must be a list of words`);
      return undefined;
    }
    const out = value.map(String);
    if (out.length === 0) errors.push(`${path} is empty: remove it, or fill it`);
    if (allowed)
      for (const v of out)
        if (!allowed.includes(v))
          errors.push(`${path}: "${v}" is not one of ${allowed.join(', ')}`);
    return out;
  };
  const number = (value: unknown, path: string, fallback: number, max: number): number => {
    if (value === undefined) return fallback;
    if (typeof value === 'number' && value >= 0 && value <= max) return value;
    errors.push(`${path} must be a number from 0 to ${max}`);
    return fallback;
  };
  const decision = (value: unknown, path: string, effects: readonly Effect[]): GovernorDecision => {
    if (!DECISIONS.includes(value as GovernorDecision)) {
      errors.push(`${path} must be one of ${DECISIONS.join(', ')}`);
      return 'deny';
    }
    const always = effects.filter((e) => ALWAYS_APPROVED.includes(e));
    if (value === 'allow' && always.length > 0)
      errors.push(`${path}: ${always.join(', ')} always need a person, "allow" is refused`);
    return value as GovernorDecision;
  };

  const top = fields(raw, '', Object.keys(DEFAULT_GOVERNOR_POLICY));
  if (top.version !== 1) errors.push('version must be 1');
  if (top.mode !== undefined) {
    if (top.mode === 'observe' || top.mode === 'enforce') policy.mode = top.mode;
    else errors.push('mode must be observe or enforce');
  }
  if (policy.mode === 'observe')
    warnings.push('mode is observe: nothing is blocked, only recorded');

  if (top.environments !== undefined) {
    const map = isMap(top.environments) ? top.environments : {};
    if (Object.keys(map).length === 0)
      errors.push('environments must name at least one environment');
    else
      policy.environments = Object.fromEntries(
        Object.entries(map).map(([name, value]) => [
          name,
          strings(value, `environments.${name}`) ?? [],
        ]),
      );
  }
  const environments = Object.keys(policy.environments);
  if (top.unmatchedEnvironment !== undefined)
    policy.unmatchedEnvironment = String(top.unmatchedEnvironment);
  else if (!environments.includes(policy.unmatchedEnvironment))
    policy.unmatchedEnvironment = environments[0]!;
  if (!environments.includes(policy.unmatchedEnvironment))
    errors.push(`unmatchedEnvironment: "${policy.unmatchedEnvironment}" is not in environments`);
  else if (environments.indexOf(policy.unmatchedEnvironment) > 0)
    warnings.push(
      `a place nobody described is treated as ${policy.unmatchedEnvironment}: a new production account would be too`,
    );

  const defaults = fields(top.defaults, 'defaults', [...EFFECTS]);
  for (const effect of EFFECTS) {
    const value = defaults[effect];
    const path = `defaults.${effect}`;
    if (isMap(value))
      policy.defaults[effect] = Object.fromEntries(
        Object.entries(value).map(([name, v]) => {
          if (!environments.includes(name)) errors.push(`${path}.${name} is not in environments`);
          return [name, decision(v, `${path}.${name}`, [effect])];
        }),
      );
    else if (value !== undefined) policy.defaults[effect] = decision(value, path, [effect]);
  }

  if (top.rules !== undefined && !Array.isArray(top.rules)) errors.push('rules must be a list');
  for (const [index, item] of (Array.isArray(top.rules) ? top.rules : []).entries()) {
    const path = `rules[${index}]`;
    const r = fields(item, path, [
      'name',
      'tools',
      'effects',
      'environments',
      'agents',
      'resources',
      'verbs',
      'decision',
    ]);
    if (typeof r.name !== 'string' || !r.name) errors.push(`${path}.name is missing`);
    const effects = strings(r.effects, `${path}.effects`, EFFECTS) as Effect[] | undefined;
    if (r.decision === 'allow' && !effects)
      errors.push(`${path}: an "allow" must say which effects it covers (read, write)`);
    const rule: GovernorRule = {
      name: String(r.name ?? index),
      decision: decision(r.decision, `${path}.decision`, effects ?? []),
    };
    if (effects) rule.effects = effects;
    const envs = strings(r.environments, `${path}.environments`, environments);
    if (envs) rule.environments = envs;
    for (const key of ['tools', 'agents', 'resources', 'verbs'] as const) {
      const value = strings(r[key], `${path}.${key}`);
      if (value) rule[key] = value;
    }
    const earlier = policy.rules.find((other) => covers(other, rule));
    if (earlier)
      warnings.push(`${path} "${rule.name}" never applies: "${earlier.name}" comes first`);
    policy.rules.push(rule);
  }

  const a = fields(top.approvals, 'approvals', Object.keys(policy.approvals));
  const day = 24 * 60 * 60;
  policy.approvals = {
    waitSeconds: number(a.waitSeconds, 'approvals.waitSeconds', policy.approvals.waitSeconds, 3600),
    validSeconds: number(
      a.validSeconds,
      'approvals.validSeconds',
      policy.approvals.validSeconds,
      day,
    ),
    retryAfterSeconds: number(
      a.retryAfterSeconds,
      'approvals.retryAfterSeconds',
      policy.approvals.retryAfterSeconds,
      day,
    ),
    delaySeconds: number(
      a.delaySeconds,
      'approvals.delaySeconds',
      policy.approvals.delaySeconds,
      3600,
    ),
    twoPeople:
      Array.isArray(a.twoPeople) && a.twoPeople.length === 0
        ? []
        : (strings(a.twoPeople, 'approvals.twoPeople', environments) ??
          policy.approvals.twoPeople.filter((e) => environments.includes(e))),
    from: a.from === 'team' ? 'team' : 'anywhere',
  };
  if (a.from !== undefined && a.from !== 'team' && a.from !== 'anywhere')
    errors.push('approvals.from must be anywhere or team');

  if (top.agents !== undefined && !isMap(top.agents))
    errors.push('agents must be a list of names and limits');
  for (const [name, value] of Object.entries(isMap(top.agents) ? top.agents : {})) {
    const path = `agents.${name}`;
    const l = fields(value, path, ['tools', 'environments', 'effects', 'changesPerHour']);
    const tools = strings(l.tools, `${path}.tools`);
    const envs = strings(l.environments, `${path}.environments`, environments);
    const effects = strings(l.effects, `${path}.effects`, EFFECTS) as Effect[] | undefined;
    policy.agents[name] = {
      ...(tools ? { tools } : {}),
      ...(envs ? { environments: envs } : {}),
      ...(effects ? { effects } : {}),
      ...(l.changesPerHour !== undefined
        ? { changesPerHour: number(l.changesPerHour, `${path}.changesPerHour`, 0, 100_000) }
        : {}),
    };
  }
  if (top.changesPerHour !== undefined && top.changesPerHour !== null)
    policy.changesPerHour = number(top.changesPerHour, 'changesPerHour', 0, 100_000);

  if (top.slack !== undefined && top.slack !== null) {
    const s = fields(top.slack, 'slack', ['channel', 'approvers']);
    if (typeof s.channel !== 'string' || !s.channel) errors.push('slack.channel is missing');
    const people = isMap(s.approvers) ? s.approvers : {};
    if (Object.keys(people).length === 0)
      errors.push('slack.approvers must link Slack user ids to names');
    for (const [id, who] of Object.entries(people))
      if (!/^[UW][A-Z0-9]{5,}$/.test(id) || typeof who !== 'string')
        errors.push(`slack.approvers.${id} must be a Slack user id followed by a name`);
    policy.slack = {
      channel: String(s.channel ?? ''),
      approvers: Object.fromEntries(Object.entries(people).map(([id, who]) => [id, String(who)])),
    };
  }
  if (top.passports !== undefined) {
    if (top.passports === 'optional' || top.passports === 'required')
      policy.passports = top.passports;
    else errors.push('passports must be optional or required');
  }
  if (top.admission !== undefined && top.admission !== null) {
    const a = fields(top.admission, 'admission', ['agents', 'ignore']);
    if (a.agents !== undefined && !isMap(a.agents))
      errors.push('admission.agents must link Kubernetes users to agent names');
    for (const [user, agent] of Object.entries(isMap(a.agents) ? a.agents : {}))
      if (typeof agent === 'string' && agent) policy.admission.agents[user] = agent;
      else errors.push(`admission.agents.${user} must be the name of an agent`);
    policy.admission.ignore = strings(a.ignore, 'admission.ignore') ?? [];
    if (policy.admission.ignore.includes('*'))
      warnings.push('admission.ignore contains *: only the users in admission.agents are governed');
  }
  if (top.contain !== undefined && top.contain !== null) {
    const c = fields(top.contain, 'contain', Object.keys(policy.contain));
    const words = (name: 'hosts' | 'unmetered' | 'codeOnlyTo' | 'write' | 'secrets'): string[] =>
      Array.isArray(c[name]) && c[name].length === 0
        ? []
        : (strings(c[name], `contain.${name}`) ?? policy.contain[name]);
    if (c.unlisted !== undefined && c.unlisted !== 'deny' && c.unlisted !== 'approve')
      errors.push('contain.unlisted must be deny or approve');
    policy.contain = {
      hosts: words('hosts'),
      unlisted: c.unlisted === 'approve' ? 'approve' : 'deny',
      uploadMB: number(c.uploadMB, 'contain.uploadMB', policy.contain.uploadMB, 1_000_000),
      unmetered: words('unmetered'),
      codeOnlyTo: words('codeOnlyTo'),
      write: words('write'),
      secrets: words('secrets'),
    };
    for (const name of ['hosts', 'unmetered'] as const)
      for (const host of policy.contain[name])
        if (!/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d+)?$/i.test(host))
          errors.push(
            `contain.${name}: "${host}" is not a host. Use example.com, *.example.com or example.com:8080`,
          );
    for (const address of policy.contain.codeOnlyTo)
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*(:\d+)?\/[\w./~-]*[\w~-]$/i.test(address))
        errors.push(
          `contain.codeOnlyTo: "${address}" must be a host and the path of the model, without *: api.example.com/v1/messages`,
        );
      else if (/\/\.{0,2}(\/|$)/.test(address))
        errors.push(`contain.codeOnlyTo: "${address}" is not a plain path`);
    for (const name of ['write', 'secrets'] as const)
      for (const path of policy.contain[name])
        if (!/^(~\/|\/)[^"\\\n]+$/.test(path))
          errors.push(`contain.${name}: "${path}" must start with / or ~/`);
  }
  return { policy, errors, warnings };
}

/** Everything `b` matches is already matched by `a`. Exact lists only, to never warn wrongly. */
function covers(a: GovernorRule, b: GovernorRule): boolean {
  return (['tools', 'effects', 'environments', 'agents', 'resources', 'verbs'] as const).every(
    (key) => {
      const wide = a[key] as string[] | undefined;
      const narrow = b[key] as string[] | undefined;
      return !wide || (narrow !== undefined && narrow.every((v) => wide.includes(v)));
    },
  );
}
