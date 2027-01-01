const API_BASE = '/api';

export interface SessionData {
  id: string;
  objective: string;
  agent: string | null;
  model: string | null;
  working_dir: string;
  git_branch: string | null;
  git_commit_before: string | null;
  started_at: string;
  ended_at: string | null;
  status: string;
  total_cost_usd: number;
  total_tokens: number;
  total_actions: number;
  final_drift_score: number | null;
  developer: string | null;
  /** The session this one is a copy of. */
  forked_from: string | null;
  counts: SessionCounts;
  usage: SessionUsage;
}

/** Counted by the server, once for every page. An action is only one kind of event. */
export interface SessionCounts {
  events: number;
  actions: number;
  commands: number;
  /** Times a file was written, deleted or renamed. */
  writes: number;
  /** Different files among them. */
  files: number;
  blocked: number;
  errors: number;
}

/** What the transcript of the agent says it used. `null` when nothing was read. */
export interface SessionUsage {
  responses: number;
  tokens: number | null;
  cached_tokens: number;
  cost_usd: number | null;
  last_at: string | null;
  /** Counts left out because they were older than the recording. */
  left_out: number;
  /** Older versions wrote the same cost twice. It is counted once. */
  counted_twice: boolean;
  /** Models without a known price, counted at the price of another one. */
  guessed_models: string[];
}

export interface SessionStatsData {
  total_events: number;
  command_count: number;
  file_count: number;
  llm_count: number;
  api_count: number;
  git_count: number;
  error_count: number;
  guardrail_count: number;
  total_cost_usd: number;
  total_duration_ms: number;
}

export interface SessionComparisonData {
  session: SessionData;
  stats: SessionStatsData;
  durationMs: number;
  filesChanged: string[];
  topCostFiles: Array<{ path: string; cost: number }>;
}

export interface EventData {
  id: string;
  session_id: string;
  sequence: number;
  timestamp: string;
  type: string;
  data: string;
  drift_score: number | null;
  drift_flag: string | null;
  cost_usd: number;
  duration_ms: number;
}

export interface DriftSnapshot {
  id: string;
  score: number;
  flag: string;
  reason: string;
  created_at: string;
}

export interface RcaCausalStep {
  sequence: number;
  type: string;
  description: string;
  timestamp: string;
  relevance: 'root_cause' | 'contributing' | 'effect' | 'context';
  explanation: string;
}

export interface RcaErrorPattern {
  pattern: string;
  count: number;
  sequences: number[];
}

export interface RcaResult {
  summary: string;
  outcome: 'success' | 'failure' | 'partial' | 'unknown';
  primaryError: {
    sequence: number;
    type: string;
    description: string;
    timestamp: string;
  } | null;
  causalChain: RcaCausalStep[];
  driftAnalysis: {
    trend: 'stable' | 'declining' | 'volatile' | 'improving';
    lowestScore: number;
    highestScore: number;
    inflectionPoint: {
      sequence: number;
      scoreBefore: number;
      scoreAfter: number;
      triggerDescription: string;
    } | null;
  } | null;
  errorPatterns: RcaErrorPattern[];
  suggestions: string[];
  confidence: 'high' | 'medium' | 'low';
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function read<T>(res: Response): Promise<T> {
  if (res.ok) return res.json() as Promise<T>;
  // Its folder was moved or removed since. The first project is always there.
  if (res.status === 410 && chosenProject()) chooseProject(null);
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  throw new ApiError(res.status, body?.error ?? `The server answered ${res.status}`);
}

const PROJECT = 'hawkeye-project';

/** Project these pages look at. Nothing chosen: the one `hawkeye serve` was started in. */
export function chosenProject(): string | null {
  try {
    return localStorage.getItem(PROJECT);
  } catch {
    return null;
  }
}

/** Everything on the screen belongs to the old one: the page starts again. */
export function chooseProject(path: string | null): void {
  if (path === null) localStorage.removeItem(PROJECT);
  else localStorage.setItem(PROJECT, path);
  window.location.assign('/');
}

/** Says which project. A header only holds simple letters, a folder can have others. */
export function placed(): Record<string, string> {
  const project = chosenProject();
  return project ? { 'X-Hawkeye-Project': encodeURIComponent(project) } : {};
}

interface NativeBridge {
  webkit: {
    messageHandlers: {
      hawkeye: {
        postMessage(message: object): Promise<{ status: number; type: string; data: string }>;
      };
    };
  };
}

export async function dashboardRequest(path: string, options: RequestInit): Promise<Response> {
  if (window.location.protocol !== 'hawkeye:') return fetch(path, options);
  const bridge = (window as unknown as NativeBridge).webkit.messageHandlers.hawkeye;
  const response = await bridge.postMessage({
    method: options.method ?? 'GET',
    path,
    body: options.body ?? '',
    project: new Headers(options.headers).get('X-Hawkeye-Project') ?? '',
  });
  const bytes = Uint8Array.from(atob(response.data), (c) => c.charCodeAt(0));
  return new Response(bytes, {
    status: response.status,
    headers: { 'Content-Type': response.type },
  });
}

export async function fetchJson<T>(url: string): Promise<T> {
  return read<T>(await dashboardRequest(url, { cache: 'no-store', headers: placed() }));
}

export async function postJson<T>(url: string, body: unknown): Promise<T> {
  return read<T>(
    await dashboardRequest(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...placed() },
      body: JSON.stringify(body),
    }),
  );
}

// ─── Protection ──────────────────────────────────────────────

export type Role = 'viewer' | 'operator' | 'admin';
export type Decision = 'allow' | 'ask' | 'deny';

export interface Signal {
  id: string;
  category: string;
  score: number;
  title: string;
  refs: string[];
  evidence: string;
}

export interface AuditEntry {
  seq: number;
  time: string;
  kind: string;
  actor: string;
  project: string | null;
  session: string | null;
  agent: string | null;
  tool: string | null;
  action: string | null;
  decision: Decision | null;
  score: number | null;
  reason: string | null;
  signals: Signal[];
  /** Facts of a governed command: place, resources, preview, exit code. */
  detail: Record<string, unknown> | null;
  hash: string;
}

export interface Approval {
  id: string;
  project: string;
  session: string;
  agent: string;
  tool: string;
  action: string;
  reason: string;
  score: number;
  created: string;
  /** Only for commands held by the governor. */
  detail?: {
    effect: string;
    environment: string;
    facts: Record<string, string>;
    resources: string[];
    preview: string;
    intent: string | null;
    people: number;
    onceOnly: boolean;
    confirm: string | null;
    /** Asked by the hook: a comparison of the paths, not a dry run. */
    retry?: boolean;
  } | null;
  votes?: { by: string; at: string }[];
}

export interface Waiting extends Approval {
  /** Until then the command waits, and goes on by itself after a yes. */
  waitsUntil: string | null;
  /** After that the request is forgotten, and the action stays refused. */
  closesAt: string;
  /** Causes that one answer settles for the whole project. */
  offers: { kind: 'text' | 'host'; value: string; label: string }[];
}

export interface ClosedApproval extends Approval {
  status: 'pending' | 'approved' | 'refused' | 'used';
  scope: 'once' | 'session' | 'always' | null;
  decidedBy: string | null;
  decidedAt: string | null;
  /** Entry of the journal, and the words written there. */
  entry: number | null;
  answer: string | null;
}

export interface ApprovalsData {
  pending: Waiting[];
  closed: ClosedApproval[];
  approvers: string[];
  from: 'anywhere' | 'team';
}

export type Level = 'protected' | 'partial' | 'observing' | 'frozen' | 'degraded';

/** `held`: blocked or asked about. `watched`: written down, never stopped. */
export type Cover = 'held' | 'watched' | 'none';

export interface Coverage {
  mode: string;
  covers: { id: string; label: string; state: Cover; detail: string }[];
  blind: string[];
}

export interface SetupStep {
  id: string;
  title: string;
  why: string;
  state: 'done' | 'next' | 'later';
  command?: string;
  page?: string;
}

export interface PostureItem {
  id: string;
  label: string;
  state: 'on' | 'partial' | 'off' | 'problem';
  detail: string;
  gap?: string;
  command?: string;
  page?: string;
}

export interface AttackList {
  attacks: { total: number; stopped: number };
  benign: { total: number; stopped: number };
  injections: { total: number; flagged: number };
  benignOutputs: { total: number; flagged: number };
  missed: string[];
  falsePositives: string[];
  latencyMs: { calls: number; p50: number; p95: number; max: number };
}

export interface Scenario {
  id: number | string;
  name: string;
  expected: string;
  verdict: string;
  problem: string | null;
  detected?: number | null;
  total?: number;
  evidence?: string;
  why?: string;
  note?: string;
  /** What a person can do about a missed one. `uses`: a line of the protections, for its state. */
  actions?: { text: string; command?: string; page?: string; uses?: string }[];
}

export interface Evidence {
  date: string;
  version: string;
  commit: string;
  modified: number;
  platform: string;
  tests: { passed: number; failed: number; skipped: number };
  lists: { known: AttackList; heldOut: AttackList };
  intrusion: Scenario[];
  runs: string | null;
}

export interface HomeData {
  machineOnly?: boolean;
  /** Hawkeye changed on the disk since this server started. */
  updated?: boolean;
  project: string;
  state: { level: Level; title: string; reason: string; since: string | null };
  frozen: StopOrder | null;
  stopped: StopOrder | null;
  next: { title: string; why: string; command?: string; page?: string };
  posture: PostureItem[];
  coverage: Coverage;
  /** Last talk with the team server, or with a machine that follows this one. */
  lastContact: string | null;
  approvals: Waiting[];
  decisions: AuditEntry[];
  proofs: Evidence | null;
  /** What lowers the protection wants the personal code of who is signed in. */
  needsCode: boolean;
}

export interface ActivityQuery {
  q?: string;
  agent?: string;
  tool?: string;
  session?: string;
  decision?: string;
  kind?: string;
  risk?: string;
  rule?: string;
  before?: number;
  limit?: number;
}

export interface ActivityData {
  entries: AuditEntry[];
  more: boolean;
  read: number;
  facets: { agents: string[]; tools: string[] };
}

export interface Autonomy {
  level: 0 | 1 | 2 | null;
  title: string;
  detail: string;
}

export interface AgentRow {
  name: string;
  last: string;
  allowed: number;
  asked: number;
  refused: number;
  changes: number;
  sessions: number;
  autonomy: Autonomy;
  limits: Record<string, unknown> | null;
}

export interface PassportRow {
  id: string;
  agent: string;
  owner: string;
  mandate: string;
  model?: string;
  issued: string;
  expires: string;
  tools?: string[];
  environments?: string[];
  effects?: string[];
  budget?: number;
  problem: string | null;
  revoked: { by: string; time: string } | null;
  /** From the one a person gave to this one. */
  chain: { id: string; agent: string }[];
  spent: number;
  autonomy: Autonomy;
}

export interface AgentsData {
  agents: AgentRow[];
  passports: PassportRow[];
  passportsProblem: string | null;
  passportsRequired: boolean;
  budget: {
    perSession: number | null;
    perHour: number | null;
    tokens: number | null;
    action: 'deny' | 'ask' | 'warn';
    changesPerHour: number | null;
    uploadMB: number;
  };
  choices: { tools: string[]; environments: string[]; effects: string[] };
  needsCode: boolean;
}

export interface NewPassport {
  agent: string;
  mandate: string;
  tools: string[];
  environments: string[];
  effects: string[];
  budget: number;
  hours: number;
  model?: string;
  code?: string;
}

export type GovernorDecision = 'allow' | 'approve' | 'deny';

export interface PolicyVersion {
  number: number;
  time: string;
  by: string;
  hash: string;
  signedBy: string | null;
  restores: number | null;
}

export interface GovernorData {
  /** The way to a policy that blocks. The last step is never done by Hawkeye. */
  setup: SetupStep[];
  active: (PolicyVersion & { source: string }) | null;
  altered: string | null;
  mode: 'observe' | 'enforce';
  environments: Record<string, string[]>;
  defaults: Record<string, GovernorDecision | Record<string, GovernorDecision>>;
  rules: {
    name: string;
    decision: GovernorDecision;
    tools?: string[];
    effects?: string[];
    environments?: string[];
    agents?: string[];
    resources?: string[];
    verbs?: string[];
  }[];
  approvals: { waitSeconds: number; twoPeople: string[]; delaySeconds: number };
  limits: Record<string, Record<string, unknown>>;
  changesPerHour: number | null;
  passports: 'optional' | 'required';
  file: { source: string; same: boolean } | null;
  template: string;
  signers: string[];
  versions: (PolicyVersion & { mode: string })[];
  guardrails: {
    id: string;
    label: string;
    state: 'on' | 'off';
    builtIn: string | null;
    yours: string;
  }[];
  ownRules: number;
  sharedRules: number;
  problem: string | null;
  untrusted: string[];
  shims: string[];
  needsCode: boolean;
}

export type PolicyCheck =
  | { valid: false; problem: string }
  | {
      valid: true;
      mode: 'observe' | 'enforce';
      warnings: string[];
      signedBy: string | null;
      needsSignature: string[] | null;
      days: number;
      impact: {
        total: number;
        allowed: number;
        asked: number;
        refused: number;
        changed: {
          time: string;
          action: string;
          environment: string;
          before: GovernorDecision;
          after: GovernorDecision;
          source: string;
        }[];
      };
    };

export interface JournalCheck {
  ok: boolean;
  entries: number;
  problem: string | null;
  brokenAt: number | null;
  time: string;
}

export interface AppSummary {
  name: string;
  id: string;
  version: string;
  taken: string;
  signature: {
    valid: boolean;
    team: string | null;
    authority: string | null;
    hardened: boolean;
    notarized: boolean | null;
  };
  entitlements: string[];
  usages: string[];
  hosts: string[];
  hostCount: number;
  identifiers: string[];
  files: number;
  programs: number;
  wasm: { path: string; size: number }[];
  opaque: { path: string; size: number }[];
}

/** One application, read by the monitor each time it changes. */
export interface WatchedApp {
  path: string;
  app: string;
  version: string | null;
  read: string;
  /** Companies written in its files. It does not prove that they are called. */
  named: Omit<AppTraffic['trackers'][number], 'requests' | 'values' | 'sent'>[];
  unanswered: number;
  update: { from: string; to: string; at: string; added: string[] } | null;
  problem: string | null;
}

export interface AppsData {
  watched: WatchedApp[];
  watching: string;
  /** Applications that are not known to run agents, not read yet. */
  others: string[];
  supported: boolean;
  apps: {
    path: string;
    report: AppSummary | null;
    changes: { level: 'high' | 'medium' | 'low'; text: string }[];
    reference: { version: string; taken: string } | null;
    lastRead: { version: string; taken: string } | null;
  }[];
}

export type Severity = 'critical' | 'high' | 'medium' | 'low';
export type Verdict = 'suspicious' | 'look' | 'unsigned' | 'fine';

export interface Incident {
  id: string;
  rule: string;
  severity: Severity;
  title: string;
  why: string;
  /** When this is harmless. */
  normal: string;
  facts: Record<string, string>;
  steps: { text: string; command?: string }[];
  process: { pid: number; path: string } | null;
  /** `*` counts many that are alike. */
  key: string;
  first: string;
  last: string;
  times: number;
  status: 'open' | 'closed';
  closed: { by: string; at: string; note: string } | null;
  paused: { by: string; at: string } | null;
  entry: number;
}

export interface Program {
  path: string;
  name: string;
  maker: 'system' | 'apple' | 'identified' | 'none' | 'unknown';
  by: string | null;
  startsAlone: boolean;
  outside: boolean;
  verdict: Verdict;
  reasons: string[];
}

export interface AgentUse {
  name: string;
  pid: number;
  chain: string[];
  neverAsks: boolean;
  checked: boolean | null;
  verdict: Verdict;
  reasons: string[];
}

export interface AppTraffic {
  app: string;
  hosts: number;
  trackers: {
    host: string;
    company: string;
    purpose: 'fraud' | 'analytics' | 'replay' | 'ads' | 'errors';
    /** Real name of the server, when the host hides whose it is. */
    target: string | null;
    requests: number;
    values: number;
    sent: ('title' | 'address' | 'email')[];
  }[];
}

export interface MachineData {
  watch: {
    running: boolean;
    first: string | null;
    last: string | null;
    /** From 0 to 1. `null`: never watched. */
    watched: number | null;
    since: string | null;
    holes: { from: string; to: string; why: 'off' | 'asleep' }[];
  };
  sources: { id: string; state: 'ok' | 'limited' | 'off' | 'failed'; detail: string }[] | null;
  callers: { name: string; path: string; hosts: number; ports: number[] }[] | null;
  /** `null`: not read. */
  apps: AppTraffic[] | null;
  findings: {
    time: string;
    programs: Program[];
    agents: AgentUse[];
    guards: { id: string; label: string; on: boolean | null; detail: string }[] | null;
    rights: boolean;
  } | null;
  incidents: Incident[];
}

export interface SentinelData {
  machine: MachineData;
  known: { rule: string; key: string; by: string; until: string; note: string }[];
  /** Addresses told about an incident. */
  alerts: number;
  accepted: { by: string; at: string } | null;
  scan: {
    problems: string[];
    time: string;
    inventory: Record<string, Record<string, string>>;
    changes: {
      section: string;
      name: string;
      kind: 'new' | 'changed' | 'gone';
      before?: string;
      after?: string;
    }[];
  } | null;
  reference: boolean;
  honeytokens: { planted: number; missing: number; touched: number };
  destinations: { host: string; times: number; refused: number; last: string }[];
  contained: { time: string; agent: string | null; session: string; project: string }[];
}

export interface SystemData {
  version: string;
  home: string;
  project: string;
  databases: { path: string; size: number | null }[];
  retentionDays: number | null;
  heartbeat: boolean;
  monitor: boolean;
  outbox: { waiting: number; failing: number };
  alerts: {
    type: string;
    to: string;
    events: string[];
    tested: { time: string; problem: string | null } | null;
  }[];
  team:
    | { role: 'member'; name: string; url: string; at: string | null; problem: string | null }
    | {
        role: 'server';
        machines: {
          name: string;
          seen: string;
          version: string;
          mode: string;
          broken: string | null;
        }[];
      }
    | null;
  access: { id: string; name: string; role: Role; kind: string; expires: number | null }[] | null;
  /** This machine is the server of a team, with or without a machine in it. */
  serves: boolean;
  model: { name: string; local: boolean };
  /** Those `hawkeye init` writes. They do nothing until a person saves them. */
  suggestedRules: SettingsData['guardrails'];
}

export interface StopOrder {
  target: string;
  reason: string;
  by: string;
  time: string;
}

export interface ActiveSession {
  id: string;
  hawkeyeId: string;
  objective: string;
  agent: string | null;
  branch: string | null;
  startedAt: string;
  lastActivityAt: string;
  /** The same numbers as in the session itself. */
  actions: number | null;
  costUsd: number | null;
  drift: number | null;
}

export interface Machine {
  name: string;
  seen: string;
  mode: string;
  /** Its log no longer matches what it sent before. */
  broken: string | null;
}

export interface OverviewData {
  project: string;
  /** Machines that follow this one, when it is a team server. */
  team?: Machine[];
  days: number;
  counts: {
    allowed: number;
    asked: number;
    denied: number;
    injections: number;
    byCategory: Record<string, number>;
  };
  hooks: {
    target: 'claude' | 'codex';
    scope: string;
    guards: boolean;
    failsClosed: boolean;
    problem: string | null;
  }[];
  policy: {
    failMode: 'closed' | 'open';
    problem: string | null;
    untrusted: string[];
    alerts: number;
  };
  monitor: boolean;
  audit: { ok: boolean; entries: number; problem: string | null };
  outbox: { waiting: number; failing: number };
  stops: StopOrder[];
  /** Every change is blocked, reading is not. */
  frozen?: StopOrder | null;
  approvals: Approval[];
  recent: AuditEntry[];
  sessions: ActiveSession[];
}

export interface HealthCheck {
  name: string;
  state: 'ok' | 'warning' | 'error';
  detail: string;
}

export interface McpData {
  problem: string | null;
  servers: { name: string; kind: 'proxied' | 'direct' | 'remote' }[];
  tools: { server: string; tool: string; status: string; detail: string | null; time: string }[];
}

export interface SettingsData {
  drift: {
    enabled: boolean;
    checkEvery: number;
    provider: string;
    model: string;
    contextWindow: number;
    stopOnCritical?: boolean;
    ollamaUrl?: string;
    lmstudioUrl?: string;
  };
  guardrails: Array<{
    name: string;
    type: string;
    enabled: boolean;
    action: string;
    config: Record<string, unknown>;
  }>;
  apiKeys?: Record<string, string>;
  recording?: {
    ignorePatterns: string[];
    maxStdoutBytes: number;
    captureLlmContent: boolean;
  };
  dashboard?: {
    openBrowser: boolean;
  };
  autocorrect?: {
    enabled: boolean;
    dryRun: boolean;
    triggers: { driftCritical: boolean; errorRepeat: number; costThreshold: number };
    actions: {
      rollbackFiles: boolean;
      pauseSession: boolean;
      injectHint: boolean;
      blockPattern: boolean;
    };
  };
}

export interface PolicyRule {
  name: string;
  description?: string;
  type: string;
  enabled: boolean;
  action: 'warn' | 'block';
  config: Record<string, unknown>;
}

export interface PolicyData {
  version: '1';
  name: string;
  description?: string;
  rules: PolicyRule[];
}

export interface GlobalStatsData {
  total_sessions: number;
  active_sessions: number;
  completed_sessions: number;
  aborted_sessions: number;
  total_actions: number;
  total_cost_usd: number;
  /** `null` when no session has a score. */
  avg_drift_score: number | null;
  scored_sessions: number;
  /** Sessions whose usage was read. The totals are about them only. */
  measured_sessions: number;
  total_tokens: number;
  cached_tokens: number;
  corrected_sessions: number;
  /** Copies made by a fork. The totals count their original only. */
  copied_sessions: number;
  first_session: string | null;
  last_session: string | null;
}

const query = (values: object): string =>
  new URLSearchParams(
    Object.entries(values)
      .filter(([, value]) => value !== undefined && value !== '')
      .map(([key, value]) => [key, String(value)]),
  ).toString();

export const api = {
  me: () => fetchJson<{ name: string; role: Role }>(`${API_BASE}/me`),
  overview: (days: number, scope?: 'all') =>
    fetchJson<OverviewData>(`${API_BASE}/overview?${query({ days, scope })}`),
  home: () => fetchJson<HomeData>(`${API_BASE}/home`),
  approvals: () => fetchJson<ApprovalsData>(`${API_BASE}/approvals`),
  activity: (filter: ActivityQuery) =>
    fetchJson<ActivityData>(`${API_BASE}/activity?${query(filter)}`),
  agents: () => fetchJson<AgentsData>(`${API_BASE}/agents`),
  issuePassport: (wanted: NewPassport) =>
    postJson<{ token: string; id: string; expires: string }>(`${API_BASE}/passports`, wanted),
  revokePassport: (id: string) =>
    postJson<{ ended: number }>(`${API_BASE}/passports/${id}/revoke`, {}),
  policy: () => fetchJson<GovernorData>(`${API_BASE}/policy`),
  policyVersion: (number: number) =>
    fetchJson<{ source: string }>(`${API_BASE}/policy/versions/${number}`),
  checkPolicy: (source: string) =>
    postJson<PolicyCheck>(`${API_BASE}/policy/check`, { source, days: 30 }),
  applyPolicy: (source: string, base: number | null, code?: string) =>
    postJson<{ version: number }>(`${API_BASE}/policy/apply`, { source, base, code }),
  restorePolicy: (version: number, code?: string) =>
    postJson<{ version: number }>(`${API_BASE}/policy/restore`, { version, code }),
  evidence: () => fetchJson<Evidence | null>(`${API_BASE}/evidence`),
  verifyJournal: () => fetchJson<JournalCheck>(`${API_BASE}/journal/verify`),
  exportJournal: (since?: string) =>
    fetchJson<{ text: string; entries: number; problem: string | null; key: string }>(
      `${API_BASE}/journal/export?${query({ since })}`,
    ),
  incident: (event: string, minutes: number) =>
    fetchJson<{ minutes: number; found: AuditEntry; related: AuditEntry[] }>(
      `${API_BASE}/journal/incident?${query({ event, minutes })}`,
    ),
  report: (days: number) =>
    fetchJson<{ text: string; from: string; to: string }>(
      `${API_BASE}/journal/report?${query({ days })}`,
    ),
  explain: (body: { id: string; postMortem?: boolean; cloud?: boolean; language?: string }) =>
    postJson<{ model: string; warning: string; facts: string[]; text: string }>(
      `${API_BASE}/explain`,
      body,
    ),
  apps: () => fetchJson<AppsData>(`${API_BASE}/apps`),
  inspectApp: (path: string) => postJson<{ ok: boolean }>(`${API_BASE}/apps/inspect`, { path }),
  acceptApp: (path: string) => postJson<{ ok: boolean }>(`${API_BASE}/apps/accept`, { path }),
  sentinel: () => fetchJson<SentinelData>(`${API_BASE}/sentinel`),
  scan: () => postJson<{ ok: boolean }>(`${API_BASE}/sentinel/scan`, {}),
  answer: (
    id: string,
    action: 'close' | 'known' | 'pause' | 'continue',
    more: { note?: string; days?: number } = {},
  ) => postJson<{ ok: boolean }>(`${API_BASE}/incidents/${id}/${action}`, more),
  forgetKnown: (rule: string, key: string) =>
    postJson<{ ok: boolean }>(`${API_BASE}/incidents/forget`, { rule, key }),
  acceptScan: (scan: string) => postJson<{ ok: boolean }>(`${API_BASE}/sentinel/accept`, { scan }),
  system: () => fetchJson<SystemData>(`${API_BASE}/system`),
  testAlerts: () => postJson<{ ok: boolean }>(`${API_BASE}/alerts/test`, {}),
  health: () => fetchJson<HealthCheck[]>(`${API_BASE}/doctor`),
  decide: (
    id: string,
    approve: boolean,
    scope: 'once' | 'session' | 'always' | 'project' = 'once',
    more: { confirm?: string; note?: string } = {},
  ) => postJson<{ ok: boolean }>(`${API_BASE}/approvals/${id}`, { approve, scope, ...more }),
  freeze: (reason: string) => postJson<{ ok: boolean }>(`${API_BASE}/freeze`, { reason }),
  unfreeze: () => postJson<{ ok: boolean }>(`${API_BASE}/unfreeze`, {}),
  stop: (target: string, reason?: string) =>
    postJson<{ ok: boolean }>(`${API_BASE}/stop`, { target, reason }),
  resume: (target: string) => postJson<{ ok: boolean }>(`${API_BASE}/resume`, { target }),
  mcp: () => fetchJson<McpData>(`${API_BASE}/mcp`),
  acceptTool: (server: string, tool: string) =>
    postJson<{ ok: boolean }>(`${API_BASE}/mcp/accept`, { server, tool }),

  listSessions: (limit = 50) => fetchJson<SessionData[]>(`${API_BASE}/sessions?limit=${limit}`),

  getSession: (id: string) => fetchJson<SessionData>(`${API_BASE}/sessions/${id}`),

  getEvents: (sessionId: string) =>
    fetchJson<EventData[]>(`${API_BASE}/sessions/${sessionId}/events`),

  getDriftSnapshots: (sessionId: string) =>
    fetchJson<DriftSnapshot[]>(`${API_BASE}/sessions/${sessionId}/drift`),

  getSettings: () => fetchJson<SettingsData>(`${API_BASE}/settings`),

  saveSettings: (settings: SettingsData) =>
    postJson<{ ok: boolean }>(`${API_BASE}/settings`, settings),

  getProviders: () => fetchJson<Record<string, string[]>>(`${API_BASE}/providers`),

  getLocalProviders: () =>
    fetchJson<Record<string, { available: boolean; models: string[]; url: string }>>(
      `${API_BASE}/providers/local`,
    ),

  getStats: () => fetchJson<GlobalStatsData>(`${API_BASE}/stats`),

  deleteSession: (id: string) => postJson<{ ok: boolean }>(`${API_BASE}/sessions/${id}/delete`, {}),

  forkSession: (sessionId: string, upToSequence: number) =>
    postJson<{ ok: boolean; forkedSessionId: string }>(`${API_BASE}/sessions/${sessionId}/fork`, {
      upToSequence,
    }),

  revertFile: (eventId: string) =>
    postJson<{ ok: boolean; path?: string; error?: string }>(`${API_BASE}/revert`, {
      event_id: eventId,
    }),

  compareSessions: (ids: string[]) =>
    fetchJson<SessionComparisonData[]>(`${API_BASE}/compare?ids=${ids.join(',')}`),

  getPolicies: () => fetchJson<PolicyData | null>(`${API_BASE}/policies`),

  analyzeSession: (sessionId: string) =>
    fetchJson<RcaResult>(`${API_BASE}/sessions/${sessionId}/analyze`),

  // ─── CI Report ───

  getCIReport: (sessionId: string) =>
    fetchJson<{
      markdown: string;
      risk: string;
      passed: boolean;
      flags: string[];
      failedCommands: string[];
    }>(`${API_BASE}/sessions/${sessionId}/ci-report`),
};

// ─── WebSocket client ────────────────────────────────────────

export type WsMessage =
  | { type: 'event'; sessionId: string; event: EventData }
  | { type: 'drift_update'; sessionId: string; score: number; flag: string; reason: string }
  | { type: 'session_end'; session: { id: string; status: string } }
  /** The audit log changed: a decision, an approval, a stop. */
  | { type: 'guard' };

type WsListener = (msg: WsMessage) => void;

class HawkeyeWs {
  private ws: WebSocket | null = null;
  private listeners = new Set<WsListener>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly update = (event: Event) => {
    for (const fn of this.listeners) fn((event as CustomEvent<WsMessage>).detail);
  };

  connect(): void {
    if (window.location.protocol === 'hawkeye:') {
      window.addEventListener('hawkeye-update', this.update);
      return;
    }
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    try {
      const { protocol, host } = window.location;
      this.ws = new WebSocket(`${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}/ws`);

      this.ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data as string) as WsMessage;
          for (const fn of this.listeners) {
            fn(msg);
          }
        } catch {}
      };

      this.ws.onclose = () => {
        this.scheduleReconnect();
      };

      this.ws.onerror = () => {
        this.ws?.close();
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 3000);
  }

  subscribe(fn: WsListener): () => void {
    this.listeners.add(fn);
    this.connect();
    return () => {
      this.listeners.delete(fn);
    };
  }

  disconnect(): void {
    if (window.location.protocol === 'hawkeye:')
      window.removeEventListener('hawkeye-update', this.update);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
    }
    this.ws?.close();
    this.ws = null;
  }
}

export const hawkeyeWs = new HawkeyeWs();
