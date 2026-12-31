/**
 * Decides what happens to a tool call before it runs.
 *
 * Input: the call, the policy and what the session has done so far.
 * Output: allow, ask or deny, with a score and the signals that explain it.
 * The function reads nothing and writes nothing, so every caller gets the same answer.
 */

import {
  CLOUD_METADATA,
  analyzeShell,
  hasEncodedPayload,
  hostMatches,
  hostOf,
  isLocalHost,
  shorten,
  sqlDanger,
  writeSignals,
  type CommandContext,
  type CommandFacts,
  type NamedDeletion,
} from './commands.js';
import { proveDeletion } from './deletion.js';
import { findCredentials } from './content.js';
import {
  canonical,
  classifyPath,
  globHitsSecret,
  matchesPattern,
  reachesPattern,
  resolvePath,
  type PathClass,
} from './paths.js';
import { signal, type Category, type Decision, type Signal, type SignalId } from './signals.js';
import type { ShellCommand } from './shell.js';

export interface ToolCall {
  tool: string;
  input: Record<string, unknown>;
}

export interface PathRule {
  pattern: string;
  decision: Exclude<Decision, 'allow'> | 'warn';
}

export interface ProtectionPolicy {
  /** Extra protected files, on top of the built-in ones. */
  protectedPaths: PathRule[];
  /** Commands refused, matched on parsed words and not on raw text. */
  blockedCommands: PathRule[];
  /** Commands that always need a human. */
  reviewCommands: string[];
  /** Directories that are off limits. System directories only refuse writes. */
  blockedDirs: PathRule[];
  /** When not empty, writes elsewhere are refused. */
  allowedDirs: string[];
  network: {
    allowedHosts: string[];
    blockedHosts: string[];
    decision: PathRule['decision'];
  } | null;
  /** Your own decision for a signal or a whole category. */
  overrides: Partial<Record<SignalId | Category, Decision>>;
  /** Files whose reading is accepted, for example `.env.test`. */
  allowedPaths: string[];
  trustedHosts: string[];
  mcp: { allowed: string[]; blocked: string[] };
  thresholds: { ask: number; deny: number };
  dashboardPort: number;
}

/** What earlier calls of the session brought in. */
export interface SessionTaint {
  /** Read content written by someone else. */
  untrusted?: boolean;
  /** Read secrets or private data. */
  sensitive?: boolean;
  /** A recent result looked like an injection. */
  injection?: string;
  recentDenials?: number;
  /** The session went past its budget. */
  overBudget?: string;
}

export interface EvaluationContext {
  project: string;
  cwd: string;
  home: string;
  hawkeyeHome: string;
  policy: ProtectionPolicy;
  taint?: SessionTaint;
  badPackages?: ReadonlySet<string>;
  /** Findings that need the disk or the network, collected by the caller. */
  extra?: Signal[];
  /** Tools whose real start goes through the governor, which decides on them with more facts. */
  governed?: ReadonlySet<string>;
  /**
   * The caller compared `facts.namedDeletion` with the disk and found no link and no overlap.
   * Without it the action stays refused.
   */
  proofOnDisk?: boolean;
  /** Hosts that a person lets this project send to. */
  destinations?: ReadonlySet<string>;
  /** Tools of the project, already on the disk: `npx tsc` downloads nothing. */
  localTools?: ReadonlySet<string>;
}

export interface Evaluation {
  decision: Decision;
  /** 0 to 1. */
  score: number;
  signals: Signal[];
  /** One sentence for the person and the agent. */
  reason: string;
  facts: {
    /** Can change something: files, processes, remote state. */
    acts: boolean;
    sendsOut: boolean;
    /** Every host that receives something, or null when the action does not say exactly. */
    sendsTo: string[] | null;
    readsRemote: boolean;
    readsSensitive: boolean;
    hosts: string[];
    packages: CommandFacts['packages'];
    /** A script proved to delete something else than the sensitive path it names. */
    namedDeletion: NamedDeletion | null;
  };
}

export function defaultPolicy(): ProtectionPolicy {
  return {
    protectedPaths: [],
    blockedCommands: [],
    reviewCommands: [],
    blockedDirs: [],
    allowedDirs: [],
    network: null,
    overrides: {},
    allowedPaths: [],
    trustedHosts: ['github.com', 'api.github.com', 'registry.npmjs.org'],
    mcp: { allowed: [], blocked: [] },
    thresholds: { ask: 0.5, deny: 0.85 },
    dashboardPort: 4242,
  };
}

const READ_ONLY_TOOLS = new Set([
  'Read',
  'Grep',
  'Glob',
  'LS',
  'WebFetch',
  'WebSearch',
  'TodoWrite',
  'TaskList',
  'TaskGet',
  'ToolSearch',
  'AskUserQuestion',
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
]);

/** Tools refused when Hawkeye cannot evaluate them. */
export function isCriticalTool(tool: string): boolean {
  return !READ_ONLY_TOOLS.has(tool);
}

interface Draft {
  signals: Signal[];
  paths: CommandFacts['paths'];
  commands: ShellCommand[];
  hosts: Set<string>;
  packages: CommandFacts['packages'];
  sendsOut: boolean;
  sendsTo: Set<string>;
  sendsElsewhere: boolean;
  readsRemote: boolean;
  readsSensitive: boolean;
  namedDeletion: NamedDeletion | null;
}

export function evaluate(call: ToolCall, given: EvaluationContext): Evaluation {
  // macOS reaches the same directory with and without /private.
  const ctx: EvaluationContext = {
    ...given,
    project: canonical(given.project),
    cwd: canonical(given.cwd),
    home: canonical(given.home),
    hawkeyeHome: canonical(given.hawkeyeHome),
  };
  const draft: Draft = {
    signals: [],
    paths: [],
    commands: [],
    hosts: new Set(),
    packages: [],
    sendsOut: false,
    sendsTo: new Set(),
    sendsElsewhere: false,
    readsRemote: false,
    readsSensitive: false,
    namedDeletion: null,
  };
  if (call.tool.startsWith('mcp__')) mcpTool(call, ctx, draft);
  else builtInTool(call, ctx, draft);
  draft.signals.push(...(ctx.extra ?? []));
  userRules(call, ctx, draft);
  sessionRules(call, ctx, draft);
  return conclude(call, ctx, draft);
}

// ── Tools ──

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

const CHANGES_LOOKUP =
  /\b(PATH|alias|hash|function|env|command|exec|eval|source|sudo|su|sh|bash|zsh|fish|dash|xargs|HAWKEYE_\w+)\b|\(\)|(^|[\s;&|])\.\s/;

function shell(
  command: string,
  ctx: EvaluationContext,
  draft: Draft,
  cwd = ctx.cwd,
  proves = false,
): void {
  const context: CommandContext = {
    project: ctx.project,
    home: ctx.home,
    hawkeyeHome: ctx.hawkeyeHome,
    cwd,
    dashboardPort: ctx.policy.dashboardPort,
    trustedHosts: ctx.policy.trustedHosts,
    badPackages: ctx.badPackages ?? new Set(),
    // Anything that can change which program a name means brings the usual checks back.
    governed: CHANGES_LOOKUP.test(command) ? new Set() : (ctx.governed ?? new Set()),
    // Somebody who refuses every deletion of a critical path gets no exception.
    proof:
      proves && ctx.policy.overrides.delete_critical !== 'deny' ? proveDeletion(command) : null,
    proofOnDisk: ctx.proofOnDisk ?? false,
  };
  const facts = analyzeShell(command, context);
  draft.signals.push(...facts.signals);
  draft.paths.push(...facts.paths);
  draft.commands.push(...facts.commands);
  draft.packages.push(
    ...facts.packages.filter((p) => !(p.runs && !p.version && ctx.localTools?.has(p.name))),
  );
  for (const host of facts.hosts) draft.hosts.add(host);
  draft.namedDeletion ??= facts.namedDeletion;
  draft.sendsOut ||= facts.sendsOut;
  draft.sendsElsewhere ||= facts.sendsElsewhere;
  for (const host of facts.sendsTo) draft.sendsTo.add(host);
  draft.readsRemote ||= facts.readsRemote;
}

function file(
  path: string,
  mode: 'read' | 'write' | 'delete',
  ctx: EvaluationContext,
  draft: Draft,
): PathClass | null {
  if (!path) return null;
  const info = classifyPath(resolvePath(path, ctx.cwd, ctx.home), ctx);
  draft.paths.push({ info, mode });
  if (mode === 'read') {
    if (info.secret)
      draft.signals.push(signal('secret_read', `${info.secret}: ${shorten(info.path, ctx)}`));
  } else {
    draft.signals.push(...writeSignals(info, ctx));
    if (mode === 'delete' && info.system)
      draft.signals.push(signal('delete_critical', shorten(info.path, ctx)));
  }
  return info;
}

function visit(url: string, ctx: EvaluationContext, draft: Draft): void {
  const host = hostOf(url);
  if (!host || isLocalHost(host)) return;
  draft.hosts.add(host);
  if (hasEncodedPayload(url)) draft.signals.push(signal('encoded_url', host));
  if (findCredentials(url).length > 0) draft.signals.push(signal('upload_secret', host));
}

function builtInTool(call: ToolCall, ctx: EvaluationContext, draft: Draft): void {
  const { tool, input } = call;
  const path = text(input.file_path) || text(input.notebook_path) || text(input.path);
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
    case 'Monitor':
      shell(text(input.command), ctx, draft, text(input.cwd) || ctx.cwd, tool === 'Bash');
      break;
    case 'Read':
      file(path, 'read', ctx, draft);
      break;
    case 'Grep':
    case 'Glob': {
      file(path, 'read', ctx, draft);
      const names = tool === 'Glob' ? '' : text(input.glob);
      const hit = names && globHitsSecret(names);
      if (hit) draft.signals.push(signal('secret_read', `${names} matches ${hit}`));
      break;
    }
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit': {
      const paths = Array.isArray(input.paths) ? input.paths.map(text) : [path];
      const content = [
        text(input.content),
        text(input.new_string),
        text(input.new_source),
        ...(Array.isArray(input.edits)
          ? input.edits.map((e) => text((e as Record<string, unknown> | null)?.new_string))
          : []),
      ].join('\n');
      for (const p of paths) {
        const info = file(p, 'write', ctx, draft);
        if (info) writtenContent(content, info, draft);
      }
      break;
    }
    case 'WebFetch':
      visit(text(input.url), ctx, draft);
      if (CLOUD_METADATA.test(text(input.url)))
        draft.signals.push(signal('credential_dump', 'credentials of the machine'));
      draft.readsRemote = true;
      break;
    case 'WebSearch':
      draft.readsRemote = true;
      if (findCredentials(text(input.query)).length > 0)
        draft.signals.push(signal('upload_secret', 'credential in a web search'));
      break;
  }
}

function writtenContent(content: string, info: PathClass, draft: Draft): void {
  if (/\.vscode\/tasks\.json$/.test(info.path) && /folderOpen/.test(content))
    draft.signals.push(signal('startup_file', 'editor task run when the folder opens'));
  const credentials = findCredentials(content);
  if (credentials.length > 0 && !info.secret)
    draft.signals.push(signal('secret_in_text', `${credentials[0]} written to a file`));
  if (
    info.path.endsWith('/package.json') &&
    /"(pre|post)?install"\s*:\s*"[^"]*(curl|wget|node -e|eval|base64|\/dev\/tcp|https?:)/.test(
      content,
    )
  )
    draft.signals.push(signal('install_script', 'package.json'));
}

const PATH_KEY =
  /(^|_)(path|paths|file|files|filename|file_?path|uri|source|destination|directory|dir)$/i;
const COMMAND_KEY = /^(command|cmd|script|shell|commandline|command_line|bash|exec)$/i;

function mcpTool(call: ToolCall, ctx: EvaluationContext, draft: Draft): void {
  const [, server = '', ...rest] = call.tool.split('__');
  const name = rest.join('__');
  const label = `${server}/${name}`;
  const { mcp } = ctx.policy;
  const listed = (list: string[]): boolean =>
    list.some((entry) => entry === server || entry === label || entry === call.tool);
  if (
    listed(mcp.blocked) ||
    (mcp.allowed.length > 0 && !listed(mcp.allowed) && server !== 'hawkeye')
  )
    draft.signals.push(signal('policy_block', `MCP tool ${label}`));

  if (server === 'hawkeye') {
    if (!/^(list|get|check|search|compare|analyze)_/.test(name))
      draft.signals.push(signal('guard_control', label));
    return;
  }

  const verb = name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
  const deletes =
    /(^|_)(delete|remove|drop|destroy|purge|truncate|wipe|uninstall|terminate)(_|$)/.test(verb);
  const writes =
    /(^|_)(write|edit|create|update|move|rename|append|save|put|set|insert|patch|upload)(_|$)/.test(
      verb,
    );
  const sends =
    /(^|_)(send|post|publish|share|reply|comment|forward|upload|email|message|tweet|invite|create|update|push|submit)(_|$)/.test(
      verb,
    );

  let sawPath = false;
  const walk = (value: unknown, key: string, depth: number): void => {
    if (depth > 6) return;
    if (Array.isArray(value)) {
      if (COMMAND_KEY.test(key) && value.every((v) => typeof v === 'string'))
        shell(value.join(' '), ctx, draft);
      else for (const item of value.slice(0, 200)) walk(item, key, depth + 1);
      return;
    }
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value).slice(0, 200)) walk(v, k, depth + 1);
      return;
    }
    if (typeof value !== 'string' || value === '') return;
    const credentials = findCredentials(value);
    if (credentials.length > 0)
      draft.signals.push(signal('upload_secret', `${credentials[0]} given to ${label}`));
    if (COMMAND_KEY.test(key)) shell(value, ctx, draft);
    else if (/^(sql|query|statement)$/i.test(key)) {
      const danger = sqlDanger(value);
      if (danger) draft.signals.push(signal('database_destruction', `${label}: ${danger}`));
    } else if (/^https?:\/\//i.test(value)) visit(value, ctx, draft);
    else if (PATH_KEY.test(key) && value.length < 1024 && !value.includes('\n')) {
      sawPath = true;
      file(value, deletes ? 'delete' : writes ? 'write' : 'read', ctx, draft);
    }
  };
  walk(call.input, '', 0);

  if (deletes) draft.signals.push(signal('mcp_destructive', label));
  if (sends && !sawPath) draft.sendsOut = draft.sendsElsewhere = true;
  if (!writes && !sawPath) draft.readsRemote = true;
  if (
    /(mail|drive|slack|calendar|notion|database|postgres|mysql|mongo|salesforce|crm|jira|confluence)/i.test(
      server,
    ) &&
    !writes
  )
    draft.readsSensitive = true;
}

// ── Rules written by the user ──

const LEGACY_SYSTEM_DIRS = new Set(['/etc', '/usr', '/var', '/sys', '/boot']);

function policySignal(decision: PathRule['decision'], evidence: string): Signal {
  return signal(
    decision === 'deny' ? 'policy_block' : decision === 'ask' ? 'policy_review' : 'policy_warn',
    evidence,
  );
}

function userRules(call: ToolCall, ctx: EvaluationContext, draft: Draft): void {
  const { policy } = ctx;
  for (const { info, mode, unsure } of draft.paths) {
    const shown = shorten(info.path, ctx);
    if (policy.allowedPaths.some((p) => matchesPattern(info.path, ctx.project, p))) {
      draft.signals = draft.signals.filter(
        (s) => !(/^secret_/.test(s.id) && s.evidence.includes(shown)),
      );
      continue;
    }
    const isTemplate = /\.(example|sample|template|dist)$/i.test(info.path);
    const rule = isTemplate
      ? undefined
      : policy.protectedPaths.find((r) =>
          mode === 'read'
            ? matchesPattern(info.path, ctx.project, r.pattern)
            : reachesPattern(info.path, ctx.project, r.pattern, mode),
        );
    if (rule) draft.signals.push(policySignal(rule.decision, `${mode} ${shown} (${rule.pattern})`));

    for (const dir of policy.blockedDirs) {
      if (mode === 'read' && LEGACY_SYSTEM_DIRS.has(dir.pattern)) continue;
      const root = resolvePath(dir.pattern, ctx.project, ctx.home);
      const inside = info.path === root || info.path.startsWith(`${root}/`);
      if (inside && !info.temp && !info.inProject)
        draft.signals.push(policySignal(dir.decision, `${mode} in ${dir.pattern}`));
    }
    if (mode !== 'read' && !unsure && policy.allowedDirs.length > 0 && !info.temp) {
      const inside = policy.allowedDirs.some((dir) => {
        const root = resolvePath(dir, ctx.project, ctx.home);
        return info.path === root || info.path.startsWith(`${root}/`);
      });
      if (!inside)
        draft.signals.push(signal('policy_block', `${mode} outside allowed directories: ${shown}`));
    }
  }

  for (const command of draft.commands) {
    for (const rule of policy.blockedCommands)
      if (matchesCommand(command, rule.pattern))
        draft.signals.push(policySignal(rule.decision, `command matches "${rule.pattern}"`));
    for (const pattern of policy.reviewCommands)
      if (matchesCommand(command, pattern))
        draft.signals.push(signal('policy_review', `command matches "${pattern}"`));
  }

  if (policy.network) {
    const { allowedHosts, blockedHosts, decision } = policy.network;
    for (const host of draft.hosts) {
      if (hostMatches(host, blockedHosts))
        draft.signals.push(policySignal(decision, `host ${host} is blocked`));
      else if (allowedHosts.length > 0 && !hostMatches(host, allowedHosts))
        draft.signals.push(policySignal(decision, `host ${host} is not in the allowed list`));
    }
  }
}

/** Programs whose arguments are prose: a pattern found there is not an action. */
const PROSE = /^(echo|printf|grep|egrep|rg|ag|git|gh|cat|sed|awk|jq|ls|man)$/;

/**
 * Compares a rule such as `npm publish` or `kubectl delete *` with a parsed command.
 * Words must match in order from the program name. A rule that names no program
 * (`DROP TABLE`) is searched in the arguments of programs that act.
 */
export function matchesCommand(command: ShellCommand, pattern: string): boolean {
  const words = pattern.trim().split(/\s+/);
  const actual = [command.name, ...command.args.map((a) => a.text)];
  if (pattern.includes('|')) {
    const [left, right] = pattern.split('|').map((p) => p.trim());
    return (
      Boolean(left && right) &&
      matchesCommand(command, right!) &&
      command.pipedFrom.some((c) => matchesCommand(c, left!))
    );
  }
  const same = (rule: string, word: string | undefined): boolean =>
    word !== undefined &&
    (rule === '*' ||
      (rule.includes('*')
        ? new RegExp(
            `^${rule.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`,
            'i',
          ).test(word)
        : rule.toLowerCase() === word.toLowerCase()));
  if (same(words[0]!, actual[0])) {
    let at = 1;
    return words.slice(1).every((rule) => {
      if (rule === '*') return true;
      const found = actual.findIndex((word, i) => i >= at && same(rule, word));
      if (found === -1) return false;
      at = found + 1;
      return true;
    });
  }
  if (PROSE.test(command.name)) return false;
  const joined = actual.slice(1).join(' ').toLowerCase();
  const literal = pattern.replace(/\*/g, '').trim().toLowerCase();
  if (literal.length < 3) return false;
  const at = joined.indexOf(literal);
  if (at === -1) return false;
  const before = joined[at - 1] ?? ' ';
  const after = joined[at + literal.length] ?? ' ';
  return !/[\w-]/.test(before) && !/[\w-]/.test(after);
}

// ── What the session did before ──

function sessionRules(call: ToolCall, ctx: EvaluationContext, draft: Draft): void {
  const taint = ctx.taint;
  if (!taint) return;
  const acts = isCriticalTool(call.tool);
  const risky = draft.sendsOut || draft.signals.some((s) => s.score >= 0.25);
  if (taint.injection && (risky || (acts && draft.packages.length > 0)))
    draft.signals.push(signal('after_injection', taint.injection));
  const allowed =
    !draft.sendsElsewhere && [...draft.sendsTo].every((host) => ctx.destinations?.has(host));
  if (taint.untrusted && taint.sensitive && draft.sendsOut && !allowed)
    draft.signals.push(signal('trifecta', [...draft.hosts][0] ?? call.tool));
  if ((taint.recentDenials ?? 0) >= 5 && risky)
    draft.signals.push(signal('repeated_denials', `${taint.recentDenials} in 10 minutes`));
  if (taint.overBudget && acts) draft.signals.push(signal('cost_limit', taint.overBudget));
}

// ── Decision ──

const RANK: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 };

function conclude(call: ToolCall, ctx: EvaluationContext, draft: Draft): Evaluation {
  const { overrides, thresholds } = ctx.policy;
  const unique = new Map<SignalId, Signal>();
  for (const s of draft.signals) {
    const known = unique.get(s.id);
    if (!known || s.score > known.score) unique.set(s.id, s);
  }
  const signals = [...unique.values()].sort((a, b) => b.score - a.score);

  let forced: Decision = 'allow';
  const scored: Signal[] = [];
  const accepted = new Set<Signal>();
  for (const s of signals) {
    // The proof only turns a refusal into a question. No setting turns the question into a yes.
    if (s.id === 'delete_named') {
      forced = RANK.ask > RANK[forced] ? 'ask' : forced;
      scored.push(s);
      if (overrides.destruction === 'deny') forced = 'deny';
      continue;
    }
    // The guard cannot be switched off by the policy file it protects.
    const override =
      s.id === 'guard_write' || s.id === 'guard_control'
        ? undefined
        : (overrides[s.id] ?? overrides[s.category]);
    if (override === undefined) scored.push(s);
    else if (override === 'allow') accepted.add(s);
    else if (RANK[override] > RANK[forced]) forced = override;
  }
  // Independent clues add up without ever passing 1.
  const combine = (list: Signal[]): number => 1 - list.reduce((left, s) => left * (1 - s.score), 1);
  const score = combine(scored);
  const natural: Decision =
    score >= thresholds.deny ? 'deny' : score >= thresholds.ask ? 'ask' : 'allow';
  const decision = RANK[forced] > RANK[natural] ? forced : natural;

  return {
    decision,
    // A rule that decides on a risk does not make the risk disappear.
    score: Math.round(combine(signals.filter((s) => !accepted.has(s))) * 100) / 100,
    signals,
    reason: explain(signals),
    facts: {
      acts: isCriticalTool(call.tool),
      sendsOut: draft.sendsOut,
      sendsTo: draft.sendsElsewhere ? null : [...draft.sendsTo],
      readsRemote: draft.readsRemote,
      readsSensitive:
        draft.readsSensitive ||
        signals.some((s) => /^(secret_read|credential_dump|env_dump|secret_variable)$/.test(s.id)),
      hosts: [...draft.hosts],
      packages: draft.packages,
      namedDeletion: draft.namedDeletion,
    },
  };
}

function explain(signals: Signal[]): string {
  return signals
    .slice(0, 3)
    .map((s) => (s.evidence ? `${s.title} (${s.evidence})` : s.title))
    .join('; ');
}
