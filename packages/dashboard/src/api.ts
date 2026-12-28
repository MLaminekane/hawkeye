const API_BASE = '/api';

export interface SessionData {
  id: string;
  objective: string;
  agent: string | null;
  model: string | null;
  working_dir: string;
  git_branch: string | null;
  started_at: string;
  ended_at: string | null;
  status: string;
  total_cost_usd: number;
  total_tokens: number;
  total_actions: number;
  final_drift_score: number | null;
  developer: string | null;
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
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  throw new ApiError(res.status, body?.error ?? `The server answered ${res.status}`);
}

async function fetchJson<T>(url: string): Promise<T> {
  return read<T>(await fetch(url, { cache: 'no-store' }));
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  return read<T>(
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
  } | null;
  votes?: { by: string; at: string }[];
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
  lastActivityAt: string;
  costUsd: number;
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

export interface AuditQuery {
  decision?: string;
  kind?: string;
  session?: string;
  before?: number;
  limit?: number;
  scope?: 'all';
}

export interface SettingsData {
  drift: {
    enabled: boolean;
    checkEvery: number;
    provider: string;
    model: string;
    warningThreshold: number;
    criticalThreshold: number;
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
  webhooks?: Array<{
    enabled: boolean;
    url: string;
    events: string[];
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
  avg_drift_score: number;
  total_tokens: number;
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
  audit: (filter: AuditQuery) => fetchJson<AuditEntry[]>(`${API_BASE}/audit?${query(filter)}`),
  health: () => fetchJson<HealthCheck[]>(`${API_BASE}/doctor`),
  decide: (
    id: string,
    approve: boolean,
    scope: 'once' | 'session' | 'always' = 'once',
    confirm?: string,
  ) => postJson<{ ok: boolean }>(`${API_BASE}/approvals/${id}`, { approve, scope, confirm }),
  freeze: () => postJson<{ ok: boolean }>(`${API_BASE}/freeze`, {}),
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
  private url: string;

  constructor() {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    this.url = `${proto}//${window.location.host}/ws`;
  }

  connect(): void {
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    try {
      this.ws = new WebSocket(this.url);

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
