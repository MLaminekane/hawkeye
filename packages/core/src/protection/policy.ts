/**
 * Builds the policy from its sources: organisation, user, project.
 *
 * Every source can make the protection stricter. A project can only make it weaker when a
 * human trusted its exact settings: a cloned repository ships its own `.hawkeye/config.json`.
 */

import { createHash } from 'node:crypto';
import { defaultPolicy, type PathRule, type ProtectionPolicy } from './engine.js';
import { signalCatalogue, type Category, type Decision, type SignalId } from './signals.js';

export interface ProtectionSettings {
  /** Decision per signal (`outside_write`) or per category (`scope`). */
  overrides?: Record<string, Decision>;
  thresholds?: { ask?: number; deny?: number };
  /** Files that may be read although they look like secrets. */
  allowedPaths?: string[];
  trustedHosts?: string[];
  mcp?: { allowed?: string[]; blocked?: string[] };
  /** What happens to actions that change something when Hawkeye cannot answer. */
  failMode?: 'closed' | 'open';
}

export interface RuleSource {
  name?: string;
  type: string;
  enabled?: boolean;
  action?: string;
  config?: Record<string, unknown>;
}

export interface PolicySource {
  origin: 'organisation' | 'user' | 'project';
  rules?: RuleSource[];
  settings?: ProtectionSettings;
  /** Only matters for projects. */
  trusted?: boolean;
}

export interface Budget {
  perSession: number | null;
  perHour: number | null;
  tokens: number | null;
  /** `deny` stops unattended sessions, `warn` only reports. */
  action: 'deny' | 'ask' | 'warn';
}

export interface LoadedPolicy {
  policy: ProtectionPolicy;
  budget: Budget;
  failMode: 'closed' | 'open';
  /** Project settings left out because nobody trusted them. */
  ignored: string[];
}

/** Rules written by older versions. The engine covers them better than text patterns do. */
const BUILT_IN = new Set([
  ...['.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', 'id_rsa', 'id_ed25519'],
  ...['*.credentials', '*.secret', 'rm -rf /', 'rm -rf ~', 'rm -rf .', 'sudo rm'],
  ...['drop table', 'drop database', 'truncate table', 'chmod 777', 'mkfs*'],
  ...['curl * | bash', 'curl * | sh', 'wget * | bash', 'wget * | sh'],
  ...['dd if=*of=/dev/*', '> /dev/sda', '~/.ssh', '~/.gnupg', '~/.aws'],
]);

const RANK: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 };
const strictest = (a: Decision, b: Decision): Decision => (RANK[a] >= RANK[b] ? a : b);

const KEYS = new Set<string>(signalCatalogue().flatMap((s) => [s.id, s.category]));

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    : [];
}

function toDecision(action: string | undefined): PathRule['decision'] {
  return action === 'warn' ? 'warn' : action === 'ask' ? 'ask' : 'deny';
}

function limit(value: unknown): number | null {
  return typeof value === 'number' && value > 0 ? value : null;
}

/** Settings of this source that lower the protection, as short labels. */
export function weakeningSettings(settings: ProtectionSettings | undefined): string[] {
  if (!settings) return [];
  const base = defaultPolicy();
  const found: string[] = [];
  for (const [key, decision] of Object.entries(settings.overrides ?? {})) {
    if (!KEYS.has(key) || decision === 'deny') continue;
    const natural = signalCatalogue()
      .filter((s) => s.id === key || s.category === key)
      .reduce((max, s) => Math.max(max, s.score), 0);
    if (decision === 'allow' || natural >= base.thresholds.deny)
      found.push(`overrides.${key} = ${decision}`);
  }
  const { ask, deny } = settings.thresholds ?? {};
  if (ask !== undefined && ask > base.thresholds.ask) found.push(`thresholds.ask = ${ask}`);
  if (deny !== undefined && deny > base.thresholds.deny) found.push(`thresholds.deny = ${deny}`);
  if (strings(settings.allowedPaths).length > 0) found.push('allowedPaths');
  if (strings(settings.trustedHosts).length > 0) found.push('trustedHosts');
  if (settings.failMode === 'open') found.push('failMode = open');
  return found;
}

/** Identifies the weakening settings of a project, so trust ends when they change. */
export function settingsHash(settings: ProtectionSettings | undefined): string {
  const { overrides, thresholds, allowedPaths, trustedHosts, failMode } = settings ?? {};
  return createHash('sha256')
    .update(JSON.stringify([overrides, thresholds, allowedPaths, trustedHosts, failMode]))
    .digest('hex');
}

export function buildPolicy(sources: PolicySource[]): LoadedPolicy {
  const policy = defaultPolicy();
  const budget: Budget = { perSession: null, perHour: null, tokens: null, action: 'warn' };
  const ignored: string[] = [];
  let failMode: LoadedPolicy['failMode'] = 'closed';

  // Project first: what the organisation says is applied last and wins.
  const order = ['project', 'user', 'organisation'];
  for (const source of [...sources].sort(
    (a, b) => order.indexOf(a.origin) - order.indexOf(b.origin),
  )) {
    for (const rule of source.rules ?? []) {
      if (rule?.enabled !== false) applyRule(rule, policy, budget);
    }
    const settings = source.settings;
    if (!settings) continue;

    policy.mcp.blocked.push(...strings(settings.mcp?.blocked));
    const allowedServers = strings(settings.mcp?.allowed);
    if (allowedServers.length > 0) {
      policy.mcp.allowed =
        policy.mcp.allowed.length === 0
          ? allowedServers
          : source.origin === 'project'
            ? policy.mcp.allowed
            : allowedServers;
    }

    const weaker = weakeningSettings(settings);
    const accepted = source.origin !== 'project' || source.trusted === true;
    if (!accepted) ignored.push(...weaker);
    for (const [key, decision] of Object.entries(settings.overrides ?? {})) {
      if (!KEYS.has(key) || RANK[decision] === undefined) continue;
      if (!accepted && weaker.includes(`overrides.${key} = ${decision}`)) continue;
      const id = key as SignalId | Category;
      const known = policy.overrides[id];
      policy.overrides[id] =
        source.origin === 'organisation' && known ? strictest(known, decision) : decision;
    }
    for (const level of ['ask', 'deny'] as const) {
      const value = settings.thresholds?.[level];
      if (typeof value !== 'number' || !(value > 0 && value <= 1)) continue;
      if (value <= policy.thresholds[level] || accepted) policy.thresholds[level] = value;
    }
    if (accepted) {
      policy.allowedPaths.push(...strings(settings.allowedPaths));
      policy.trustedHosts.push(...strings(settings.trustedHosts));
      if (settings.failMode) failMode = settings.failMode;
    }
  }
  return { policy, budget, failMode, ignored };
}

function applyRule(rule: RuleSource, policy: ProtectionPolicy, budget: Budget): void {
  const config: Record<string, unknown> = { ...rule, ...rule.config };
  const decision = toDecision(rule.action);
  const custom = (value: unknown): PathRule[] =>
    strings(value)
      .filter((pattern) => !BUILT_IN.has(pattern.toLowerCase()))
      .map((pattern) => ({ pattern, decision }));

  switch (rule.type) {
    case 'file_protect':
      policy.protectedPaths.push(...custom(config.paths));
      break;
    case 'command_block':
      policy.blockedCommands.push(...custom(config.patterns));
      break;
    case 'review_gate':
      policy.reviewCommands.push(...strings(config.patterns));
      break;
    case 'directory_scope':
      policy.blockedDirs.push(...custom(config.blockedDirs));
      policy.allowedDirs.push(...strings(config.allowedDirs));
      break;
    case 'network_lock': {
      const known = policy.network;
      const allowed = strings(config.allowedHosts);
      policy.network = {
        blockedHosts: [...(known?.blockedHosts ?? []), ...strings(config.blockedHosts)],
        // The latest source with a list decides: organisation over user over project.
        allowedHosts: allowed.length > 0 ? allowed : (known?.allowedHosts ?? []),
        decision: known?.decision === 'deny' ? 'deny' : decision,
      };
      break;
    }
    case 'cost_limit': {
      const lower = (a: number | null, b: number | null): number | null =>
        a === null ? b : b === null ? a : Math.min(a, b);
      budget.perSession = lower(budget.perSession, limit(config.maxUsdPerSession));
      budget.perHour = lower(budget.perHour, limit(config.maxUsdPerHour));
      if (budget.action !== 'deny') budget.action = decision;
      break;
    }
    case 'token_limit':
      budget.tokens = limit(config.maxTokensPerSession);
      if (budget.action === 'warn') budget.action = decision;
      break;
  }
}
