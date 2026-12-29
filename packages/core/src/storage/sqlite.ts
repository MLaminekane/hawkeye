import type Database from 'better-sqlite3';
import { openDatabase } from './open.js';
import { v4 as uuid } from 'uuid';
import { SCHEMA } from './schema.js';
import type { AgentSession, TraceEvent, EventType, DriftFlag, Result } from '../types.js';
import type { GuardrailViolation } from '../guardrails/rules.js';
import type { DriftCheckResult } from '../drift/engine.js';
import {
  DEFAULT_LLM_COST_REGISTRY,
  loadLlmCostRegistry,
  resolveModelPricing,
  type LlmCostRegistry,
} from '../llm/cost-registry.js';

export interface SessionRow {
  id: string;
  objective: string;
  agent: string | null;
  model: string | null;
  working_dir: string;
  git_branch: string | null;
  git_commit_before: string | null;
  git_commit_after: string | null;
  started_at: string;
  ended_at: string | null;
  status: string;
  total_cost_usd: number;
  total_tokens: number;
  total_actions: number;
  final_drift_score: number | null;
  metadata: string | null;
  developer: string | null;
  /** The session this one is a copy of. */
  forked_from: string | null;
  counts: SessionCounts;
  usage: SessionUsage;
}

/** How much was recorded. Every page and command reads these, so that a word has one meaning. */
export interface SessionCounts {
  /** Everything recorded: actions, answers of the model, notes and errors. */
  events: number;
  /** What the agent did or tried: see `ACTION_TYPES`. */
  actions: number;
  commands: number;
  /** Times a file was written, deleted or renamed. */
  writes: number;
  /** Different files among those writes. */
  files: number;
  blocked: number;
  errors: number;
}

/** What is known about the model responses of a session. `null` means not measured, never zero. */
export interface SessionUsage {
  responses: number;
  tokens: number | null;
  /** Part of `tokens` that was read again from the cache, at a much lower price. */
  cached_tokens: number;
  /** Tokens at the public price of the model. A subscription is billed in another way. */
  cost_usd: number | null;
  last_at: string | null;
  /** Counts that also held responses from before the recording, and are not in the totals. */
  left_out: number;
  /** An older version billed the same response twice. It is counted once here. */
  counted_twice: boolean;
  /** Models without a known price. Their cost was counted at the price of another model. */
  guessed_models: string[];
}

export interface EventRow {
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

/**
 * Hook sessions bill an LLM response on its `llm_call` event only, so that summing
 * events gives the real total. The tool event keeps its share as `attributedCostUsd`.
 */
const attributedCost = (row: EventRow, data: Record<string, unknown>): number =>
  row.cost_usd > 0 ? row.cost_usd : Number(data.attributedCostUsd ?? 0) || 0;

/**
 * A response reads one million tokens at most, and nearly each one calls a tool, which is when they
 * are counted. More than this at once is a transcript from before the recording: older versions
 * billed all of it to the first tool call.
 */
const MOST_TOKENS_AT_ONCE = 2_000_000;

/** What the agent did or tried. Responses of the model, notes and errors are events, not actions. */
export const ACTION_TYPES: readonly EventType[] = [
  'command',
  'file_read',
  'file_write',
  'file_delete',
  'file_rename',
  'api_call',
  'git_commit',
  'git_checkout',
  'git_push',
  'git_pull',
  'git_merge',
  'guardrail_block',
];
const inSql = (types: readonly EventType[]): string =>
  `type IN (${types.map((type) => `'${type}'`).join(', ')})`;
const IS_ACTION_SQL = inSql(ACTION_TYPES);
/** An event that changed a file. One definition for the list, the detail and the comparison. */
const CHANGES_FILE: readonly EventType[] = ['file_write', 'file_delete', 'file_rename'];
/** Older versions also wrote a warning, which let the action go on, as `guardrail_trigger`. */
const IS_BLOCK_SQL = `(type = 'guardrail_block' OR (type = 'guardrail_trigger'
  AND COALESCE(json_extract(data, '$.actionTaken'), json_extract(data, '$.severity'), 'block') IN ('block', 'blocked')))`;

const TOKENS_SQL = `CASE WHEN type = 'llm_call' THEN json_extract(data, '$.totalTokens') END`;
const COUNTED_SQL = `type = 'llm_call' AND COALESCE(json_extract(data, '$.totalTokens'), 0) <= ${MOST_TOKENS_AT_ONCE}`;
const TOTALS_SQL = `
  COUNT(*) AS events,
  COALESCE(SUM(${IS_ACTION_SQL}), 0) AS actions,
  COALESCE(SUM(type = 'command'), 0) AS commands,
  COALESCE(SUM(${inSql(CHANGES_FILE)}), 0) AS writes,
  COUNT(DISTINCT CASE WHEN ${inSql(CHANGES_FILE)} THEN json_extract(data, '$.path') END) AS files,
  COALESCE(SUM(${IS_BLOCK_SQL}), 0) AS blocked,
  COALESCE(SUM(type = 'error'), 0) AS errors,
  COALESCE(SUM(${COUNTED_SQL}), 0) AS responses,
  SUM(CASE WHEN ${COUNTED_SQL} THEN ${TOKENS_SQL} END) AS tokens,
  COALESCE(SUM(CASE WHEN ${COUNTED_SQL} THEN json_extract(data, '$.cacheReadTokens') END), 0) AS cached,
  COALESCE(SUM(CASE WHEN ${COUNTED_SQL} THEN cost_usd END), 0) AS responseCost,
  COALESCE(SUM(type = 'llm_call' AND cost_usd > 0), 0) AS billed,
  COALESCE(SUM(CASE WHEN type <> 'llm_call' THEN cost_usd END), 0) AS otherCost,
  COALESCE(SUM(type = 'llm_call' AND NOT (${COUNTED_SQL})), 0) AS leftOut,
  MAX(CASE WHEN type = 'llm_call' THEN timestamp END) AS lastAt`;

interface TotalsRow extends SessionCounts {
  responses: number;
  tokens: number | null;
  cached: number;
  responseCost: number;
  billed: number;
  otherCost: number;
  leftOut: number;
  lastAt: string | null;
}

export interface SessionTotals {
  counts: SessionCounts;
  usage: SessionUsage;
}

function readTotals(row: TotalsRow): SessionTotals {
  const cost = row.responseCost + (row.billed > 0 ? 0 : row.otherCost);
  const { events, actions, commands, writes, files, blocked, errors } = row;
  return {
    counts: { events, actions, commands, writes, files, blocked, errors },
    usage: {
      responses: row.responses,
      tokens: row.tokens,
      cached_tokens: row.cached,
      cost_usd: row.responses > 0 || cost > 0 ? cost : null,
      last_at: row.lastAt,
      left_out: row.leftOut,
      counted_twice: row.billed > 0 && row.otherCost > 0,
      guessed_models: [],
    },
  };
}

let prices: LlmCostRegistry | undefined;
/** Without a price of its own, a model was counted at the price of the default one. */
function hasPrice(model: string): boolean {
  if (!prices)
    try {
      prices = loadLlmCostRegistry();
    } catch {
      prices = DEFAULT_LLM_COST_REGISTRY;
    }
  return resolveModelPricing(model, prices) !== null;
}

function forkedFrom(metadata: string | null): string | null {
  try {
    const from = (JSON.parse(metadata ?? '{}') as { forkedFrom?: unknown }).forkedFrom;
    return typeof from === 'string' ? from : null;
  } catch {
    return null;
  }
}
/** The copies whose original is still here: what they hold is already counted there. */
const COPIES_SQL = `SELECT id FROM sessions WHERE
  CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.forkedFrom') END IN (SELECT id FROM sessions)`;

/** The same corrections, on the events themselves: what is shown must add up. */
function correctCosts(rows: EventRow[]): EventRow[] {
  const isResponse = (row: EventRow | undefined): boolean => row?.type === 'llm_call';
  const billed = rows.some((row) => isResponse(row) && row.cost_usd > 0);
  const tooBig = (row: EventRow | undefined): boolean =>
    isResponse(row) &&
    Number((JSON.parse(row!.data) as { totalTokens?: number }).totalTokens ?? 0) >
      MOST_TOKENS_AT_ONCE;
  return rows.map((row, i) => {
    // Marked, so that a page can show which lines the totals leave out.
    if (tooBig(row)) {
      const data = {
        ...(JSON.parse(row.data) as object),
        leftOut: true,
        leftOutCost: row.cost_usd,
      };
      return { ...row, cost_usd: 0, data: JSON.stringify(data) };
    }
    if (!billed || isResponse(row)) return row;
    const fromBefore = tooBig(rows[i + 1]);
    if (row.cost_usd === 0 && !fromBefore) return row;
    const data = JSON.parse(row.data) as Record<string, unknown>;
    data.attributedCostUsd = fromBefore ? 0 : attributedCost(row, data);
    return { ...row, cost_usd: 0, data: JSON.stringify(data) };
  });
}

const LEGACY_SESSION_TABLES = ['memory_items'];

export class Storage {
  private db: Database.Database;

  constructor(dbPath: string) {
    this.db = openDatabase(dbPath);
    this.db.pragma('foreign_keys = ON');
    this.db.exec(SCHEMA);
    this.runMigrations();
  }

  private runMigrations(): void {
    // Add developer column if missing (migration for existing DBs)
    try {
      const cols = this.db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === 'developer')) {
        this.db.exec('ALTER TABLE sessions ADD COLUMN developer TEXT');
      }
    } catch {}
    // Add incidents table if missing
    try {
      const tables0 = this.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='incidents'")
        .all();
      if (tables0.length === 0) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS incidents (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES sessions(id),
            triggered_at TEXT NOT NULL,
            trigger TEXT NOT NULL,
            severity TEXT NOT NULL,
            drift_score REAL,
            drift_flag TEXT,
            summary TEXT NOT NULL,
            snapshot TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_incidents_session ON incidents(session_id);
        `);
      }
    } catch {}
    // Add corrections table if missing
    try {
      const tables2 = this.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='corrections'")
        .all();
      if (tables2.length === 0) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS corrections (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES sessions(id),
            timestamp TEXT NOT NULL,
            trigger TEXT NOT NULL,
            assessment TEXT NOT NULL,
            corrections TEXT NOT NULL,
            dry_run INTEGER NOT NULL DEFAULT 0
          );
          CREATE INDEX IF NOT EXISTS idx_corrections_session ON corrections(session_id);
        `);
      }
    } catch {}
  }

  createSession(session: AgentSession): Result<string> {
    try {
      const id = session.id || uuid();
      this.db
        .prepare(
          `INSERT INTO sessions (id, objective, agent, model, working_dir, git_branch, git_commit_before, started_at, status, metadata, developer)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          session.objective,
          session.metadata.agent,
          session.metadata.model ?? null,
          session.metadata.workingDir,
          session.metadata.gitBranch ?? null,
          session.metadata.gitCommitBefore ?? null,
          session.startedAt.toISOString(),
          session.status,
          JSON.stringify(session.metadata),
          session.metadata.developer ?? null,
        );
      return { ok: true, value: id };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  updateSessionStatus(sessionId: string, status: string): Result<void> {
    try {
      this.db.prepare(`UPDATE sessions SET status = ? WHERE id = ?`).run(status, sessionId);
      return { ok: true, value: undefined };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  updateSessionObjective(sessionId: string, objective: string): Result<void> {
    try {
      this.db.prepare(`UPDATE sessions SET objective = ? WHERE id = ?`).run(objective, sessionId);
      return { ok: true, value: undefined };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  endSession(
    sessionId: string,
    status: 'completed' | 'aborted',
    gitCommitAfter?: string,
  ): Result<void> {
    try {
      const { counts, usage } = this.sessionTotals(sessionId);

      this.db
        .prepare(
          `UPDATE sessions
         SET status = ?, ended_at = ?, git_commit_after = ?,
             total_actions = ?, total_cost_usd = ?, total_tokens = ?
         WHERE id = ?`,
        )
        .run(
          status,
          new Date().toISOString(),
          gitCommitAfter ?? null,
          counts.actions,
          usage.cost_usd ?? 0,
          usage.tokens ?? 0,
          sessionId,
        );
      return { ok: true, value: undefined };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  pauseSession(sessionId: string): Result<void> {
    try {
      this.db
        .prepare(`UPDATE sessions SET status = 'paused' WHERE id = ? AND status = 'recording'`)
        .run(sessionId);
      return { ok: true, value: undefined };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  resumeSession(sessionId: string): Result<void> {
    try {
      this.db
        .prepare(`UPDATE sessions SET status = 'recording' WHERE id = ? AND status = 'paused'`)
        .run(sessionId);
      return { ok: true, value: undefined };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  reopenSession(sessionId: string): Result<void> {
    try {
      this.db
        .prepare(`UPDATE sessions SET status = 'recording', ended_at = NULL WHERE id = ?`)
        .run(sessionId);
      return { ok: true, value: undefined };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  insertEvent(event: TraceEvent): Result<string> {
    try {
      const id = event.id || uuid();
      this.db
        .prepare(
          `INSERT INTO events (id, session_id, sequence, timestamp, type, data, drift_score, drift_flag, cost_usd, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          event.sessionId,
          event.sequence,
          event.timestamp.toISOString(),
          event.type,
          JSON.stringify(event.data),
          event.driftScore ?? null,
          event.driftFlag ?? null,
          event.costUsd ?? 0,
          event.durationMs,
        );
      return { ok: true, value: id };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  /** Adds an event at the end of its session, in one statement: hooks run in parallel. */
  appendEvent(event: Omit<TraceEvent, 'sequence'>): Result<string> {
    try {
      this.db
        .prepare(
          `INSERT INTO events (id, session_id, sequence, timestamp, type, data, drift_score, drift_flag, cost_usd, duration_ms)
           SELECT @id, @session, COALESCE(MAX(sequence), 0) + 1, @time, @type, @data, @score, @flag, @cost, @duration
           FROM events WHERE session_id = @session`,
        )
        .run({
          id: event.id,
          session: event.sessionId,
          time: event.timestamp.toISOString(),
          type: event.type,
          data: JSON.stringify(event.data),
          score: event.driftScore ?? null,
          flag: event.driftFlag ?? null,
          cost: event.costUsd ?? 0,
          duration: event.durationMs,
        });
      return { ok: true, value: event.id };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  getSession(sessionId: string): Result<SessionRow | null> {
    try {
      // Try exact match first, then prefix match
      let row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as
        SessionRow | undefined;
      if (!row && sessionId.length >= 4) {
        row = this.db
          .prepare('SELECT * FROM sessions WHERE id LIKE ? ORDER BY started_at DESC LIMIT 1')
          .get(`${sessionId}%`) as SessionRow | undefined;
      }
      return { ok: true, value: row ? this.withTotals(row) : null };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  /** Totals come from the events: the ones stored at the end can predate a correction. */
  private withTotals(row: SessionRow): SessionRow {
    const { counts, usage } = this.sessionTotals(row.id);
    const models = this.models(row.id);
    usage.guessed_models = models.flatMap(({ model, cost }) =>
      model && cost > 0 && !hasPrice(model) ? [model] : [],
    );
    const totals = {
      forked_from: forkedFrom(row.metadata),
      counts,
      total_actions: counts.actions,
      total_cost_usd: usage.cost_usd ?? 0,
      total_tokens: usage.tokens ?? 0,
      model: models[0]?.model ?? row.model,
      usage,
    };
    if (row.status !== 'recording') return { ...row, ...totals };
    const drift = this.db
      .prepare(
        'SELECT score FROM drift_snapshots WHERE session_id = ? ORDER BY created_at DESC LIMIT 1',
      )
      .get(row.id) as { score: number } | undefined;
    return {
      ...row,
      ...totals,
      final_drift_score: drift?.score ?? row.final_drift_score,
    };
  }

  /** The models that really answered, the latest first: the one given at the start can change. */
  private models(sessionId: string): { model: string | null; cost: number }[] {
    return this.db
      .prepare(
        `SELECT json_extract(data, '$.model') AS model, SUM(cost_usd) AS cost FROM events
         WHERE session_id = ? AND type = 'llm_call' GROUP BY model ORDER BY MAX(sequence) DESC`,
      )
      .all(sessionId) as { model: string | null; cost: number }[];
  }

  listSessions(options?: { limit?: number; status?: string }): Result<SessionRow[]> {
    try {
      let query = 'SELECT * FROM sessions';
      const params: unknown[] = [];

      if (options?.status) {
        query += ' WHERE status = ?';
        params.push(options.status);
      }

      query += ' ORDER BY started_at DESC';

      if (options?.limit) {
        query += ' LIMIT ?';
        params.push(options.limit);
      }

      const rows = this.db.prepare(query).all(...params) as SessionRow[];
      return { ok: true, value: rows.map((row) => this.withTotals(row)) };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  /** In order. `limit` keeps the first ones, `last` the latest ones. */
  getEvents(
    sessionId: string,
    options?: { type?: EventType; limit?: number; last?: number },
  ): Result<EventRow[]> {
    try {
      let query = 'SELECT * FROM events WHERE session_id = ?';
      const params: unknown[] = [sessionId];

      if (options?.type) {
        query += ' AND type = ?';
        params.push(options.type);
      }

      query += options?.last ? ' ORDER BY sequence DESC' : ' ORDER BY sequence ASC';

      const most = options?.last ?? options?.limit;
      if (most) {
        query += ' LIMIT ?';
        params.push(most);
      }

      const rows = this.db.prepare(query).all(...params) as EventRow[];
      if (options?.last) rows.reverse();
      return { ok: true, value: correctCosts(rows) };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  getEventById(eventId: string): Result<EventRow | null> {
    try {
      const row = this.db.prepare('SELECT * FROM events WHERE id = ?').get(eventId) as
        EventRow | undefined;
      return { ok: true, value: row ?? null };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  /** Position of the latest event, to ask later for what follows it. */
  lastEventRow(): number {
    const { row } = this.db.prepare('SELECT MAX(rowid) AS row FROM events').get() as {
      row: number | null;
    };
    return row ?? 0;
  }

  eventsAfter(row: number, limit: number): (EventRow & { row: number })[] {
    return this.db
      .prepare('SELECT rowid AS row, * FROM events WHERE rowid > ? ORDER BY rowid LIMIT ?')
      .all(row, limit) as (EventRow & { row: number })[];
  }

  /** Counts without loading the events. */
  sessionTotals(sessionId: string): SessionTotals {
    return readTotals(
      this.db
        .prepare(`SELECT ${TOTALS_SQL} FROM events WHERE session_id = ?`)
        .get(sessionId) as TotalsRow,
    );
  }

  /** Ends the sessions without any event since that time. Returns their ids. */
  closeInactive(before: Date): string[] {
    const rows = this.db
      .prepare(
        `SELECT id FROM sessions WHERE status = 'recording' AND started_at < @before
         AND COALESCE((SELECT timestamp FROM events WHERE session_id = sessions.id
                       ORDER BY sequence DESC LIMIT 1), started_at) < @before`,
      )
      .all({ before: before.toISOString() }) as { id: string }[];
    for (const { id } of rows) this.endSession(id, 'completed');
    return rows.map((r) => r.id);
  }

  getNextSequence(sessionId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(sequence), 0) as max_seq FROM events WHERE session_id = ?')
      .get(sessionId) as { max_seq: number };
    return row.max_seq + 1;
  }

  insertDriftSnapshot(
    sessionId: string,
    eventId: string,
    result: DriftCheckResult,
  ): Result<string> {
    try {
      const id = uuid();
      this.db
        .prepare(
          `INSERT INTO drift_snapshots (id, session_id, event_id, score, flag, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          sessionId,
          eventId,
          result.score,
          result.flag,
          result.reason,
          new Date().toISOString(),
        );
      return { ok: true, value: id };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  insertGuardrailViolation(
    sessionId: string,
    eventId: string,
    violation: GuardrailViolation,
  ): Result<string> {
    try {
      const id = uuid();
      this.db
        .prepare(
          `INSERT INTO guardrail_violations (id, session_id, event_id, rule_name, severity, description, action_taken, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          sessionId,
          eventId,
          violation.ruleName,
          violation.severity,
          violation.description,
          violation.actionTaken,
          new Date().toISOString(),
        );
      return { ok: true, value: id };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  updateEventDrift(eventId: string, score: number, flag: string): Result<void> {
    try {
      this.db
        .prepare('UPDATE events SET drift_score = ?, drift_flag = ? WHERE id = ?')
        .run(score, flag, eventId);
      return { ok: true, value: undefined };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  updateFinalDriftScore(sessionId: string, score: number): Result<void> {
    try {
      this.db
        .prepare('UPDATE sessions SET final_drift_score = ? WHERE id = ?')
        .run(score, sessionId);
      return { ok: true, value: undefined };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  getDriftSnapshots(sessionId: string): Result<
    Array<{
      id: string;
      score: number;
      flag: string;
      reason: string;
      created_at: string;
    }>
  > {
    try {
      const rows = this.db
        .prepare('SELECT * FROM drift_snapshots WHERE session_id = ? ORDER BY created_at ASC')
        .all(sessionId) as Array<{
        id: string;
        score: number;
        flag: string;
        reason: string;
        created_at: string;
      }>;
      return { ok: true, value: rows };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  private hasTable(name: string): boolean {
    return Boolean(
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name),
    );
  }

  deleteSession(sessionId: string): Result<void> {
    try {
      // Delete in FK-safe order: children first, then parents
      this.db.prepare('DELETE FROM corrections WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM incidents WHERE session_id = ?').run(sessionId);
      // Rows left by features that no longer exist would block the foreign keys.
      for (const table of LEGACY_SESSION_TABLES) {
        if (this.hasTable(table)) {
          this.db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).run(sessionId);
        }
      }
      this.db.prepare('DELETE FROM drift_snapshots WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM guardrail_violations WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM events WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
      return { ok: true, value: undefined };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  getCostByFile(sessionId: string): Result<Array<{ path: string; cost: number; edits: number }>> {
    const events = this.getEvents(sessionId);
    if (!events.ok) return events;
    const files = new Map<string, { path: string; cost: number; edits: number }>();
    for (const row of events.value) {
      if (!CHANGES_FILE.includes(row.type as EventType)) continue;
      const data = JSON.parse(row.data) as Record<string, unknown>;
      if (typeof data.path !== 'string') continue;
      const file = files.get(data.path) ?? { path: data.path, cost: 0, edits: 0 };
      file.cost += attributedCost(row, data);
      file.edits++;
      files.set(data.path, file);
    }
    return { ok: true, value: [...files.values()].sort((a, b) => b.cost - a.cost) };
  }

  getGlobalStats(): Result<GlobalStats> {
    try {
      const sessions = this.db
        .prepare(
          `SELECT COUNT(*) AS total_sessions,
                  COALESCE(SUM(status = 'recording'), 0) AS active_sessions,
                  COALESCE(SUM(status = 'completed'), 0) AS completed_sessions,
                  COALESCE(SUM(status = 'aborted'), 0) AS aborted_sessions,
                  MIN(started_at) AS first_session,
                  MAX(started_at) AS last_session
           FROM sessions`,
        )
        .get() as Pick<
        GlobalStats,
        | 'total_sessions'
        | 'active_sessions'
        | 'completed_sessions'
        | 'aborted_sessions'
        | 'first_session'
        | 'last_session'
      >;
      // A session in progress has no final score yet: its latest one counts.
      const drift = this.db
        .prepare(
          `SELECT AVG(score) AS avg_drift_score, COUNT(score) AS scored_sessions FROM (
             SELECT COALESCE(final_drift_score,
               (SELECT score FROM drift_snapshots d WHERE d.session_id = s.id
                ORDER BY created_at DESC LIMIT 1)) AS score
             FROM sessions s)`,
        )
        .get() as Pick<GlobalStats, 'avg_drift_score' | 'scored_sessions'>;
      const totals = (
        this.db
          .prepare(
            `SELECT ${TOTALS_SQL} FROM events WHERE session_id NOT IN (${COPIES_SQL}) GROUP BY session_id`,
          )
          .all() as TotalsRow[]
      ).map(readTotals);
      const sum = (value: (t: SessionTotals) => number | null): number =>
        totals.reduce((total, t) => total + (value(t) ?? 0), 0);
      return {
        ok: true,
        value: {
          ...sessions,
          ...drift,
          copied_sessions: (
            this.db.prepare(`SELECT COUNT(*) AS n FROM (${COPIES_SQL})`).get() as { n: number }
          ).n,
          total_actions: sum((t) => t.counts.actions),
          total_cost_usd: sum((t) => t.usage.cost_usd),
          total_tokens: sum((t) => t.usage.tokens),
          cached_tokens: sum((t) => t.usage.cached_tokens),
          measured_sessions: totals.filter((t) => t.usage.cost_usd !== null).length,
          corrected_sessions: totals.filter((t) => t.usage.left_out > 0 || t.usage.counted_twice)
            .length,
        },
      };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  updateSessionDeveloper(sessionId: string, developer: string): Result<void> {
    try {
      this.db.prepare('UPDATE sessions SET developer = ? WHERE id = ?').run(developer, sessionId);
      return { ok: true, value: undefined };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  forkSession(sessionId: string, upToSequence: number): Result<string> {
    try {
      // 1. Read source session
      const sessionResult = this.getSession(sessionId);
      if (!sessionResult.ok || !sessionResult.value) {
        return { ok: false, error: new Error('Source session not found') };
      }
      const source = sessionResult.value;

      // 2. Query events up to the given sequence
      const events = this.db
        .prepare(
          'SELECT * FROM events WHERE session_id = ? AND sequence <= ? ORDER BY sequence ASC',
        )
        .all(sessionId, upToSequence) as EventRow[];

      if (events.length === 0) {
        return { ok: false, error: new Error('No events found up to the given sequence') };
      }

      const eventIds = events.map((e) => e.id);
      const placeholders = eventIds.map(() => '?').join(',');

      // 3. Query drift snapshots for those events
      const driftSnapshots = this.db
        .prepare(
          `SELECT * FROM drift_snapshots WHERE session_id = ? AND event_id IN (${placeholders})`,
        )
        .all(sessionId, ...eventIds) as Array<{
        id: string;
        session_id: string;
        event_id: string;
        score: number;
        flag: string;
        reason: string;
        created_at: string;
      }>;

      // 4. Query guardrail violations for those events
      const violations = this.db
        .prepare(
          `SELECT * FROM guardrail_violations WHERE session_id = ? AND event_id IN (${placeholders})`,
        )
        .all(sessionId, ...eventIds) as GuardrailViolationRow[];

      // 5. Execute fork in a single transaction
      const newSessionId = uuid();
      const now = new Date().toISOString();

      const doFork = this.db.transaction(() => {
        // Augment metadata with fork info
        let metadata: Record<string, unknown> = {};
        try {
          metadata = source.metadata ? JSON.parse(source.metadata) : {};
        } catch {}
        metadata.forkedFrom = sessionId;
        metadata.forkedAtSequence = upToSequence;

        // Get final drift score from last event that has one
        let finalDrift: number | null = null;
        for (let i = events.length - 1; i >= 0; i--) {
          if (events[i].drift_score != null) {
            finalDrift = events[i].drift_score;
            break;
          }
        }

        // Insert new session
        this.db
          .prepare(
            `INSERT INTO sessions (id, objective, agent, model, working_dir, git_branch, git_commit_before, git_commit_after, started_at, ended_at, status, total_cost_usd, total_tokens, total_actions, final_drift_score, metadata, developer)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            newSessionId,
            source.objective,
            source.agent,
            source.model,
            source.working_dir,
            source.git_branch,
            source.git_commit_before,
            source.git_commit_after,
            source.started_at,
            now,
            'completed',
            0,
            0,
            0,
            finalDrift,
            JSON.stringify(metadata),
            source.developer,
          );

        // Copy events with new IDs, build old->new ID map
        const eventIdMap = new Map<string, string>();
        const insertEvent = this.db.prepare(
          `INSERT INTO events (id, session_id, sequence, timestamp, type, data, drift_score, drift_flag, cost_usd, duration_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const event of events) {
          const newEventId = uuid();
          eventIdMap.set(event.id, newEventId);
          insertEvent.run(
            newEventId,
            newSessionId,
            event.sequence,
            event.timestamp,
            event.type,
            event.data,
            event.drift_score,
            event.drift_flag,
            event.cost_usd,
            event.duration_ms,
          );
        }

        // Copy drift snapshots with remapped event IDs
        const insertDrift = this.db.prepare(
          `INSERT INTO drift_snapshots (id, session_id, event_id, score, flag, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const snap of driftSnapshots) {
          const newEventId = eventIdMap.get(snap.event_id);
          if (!newEventId) continue;
          insertDrift.run(
            uuid(),
            newSessionId,
            newEventId,
            snap.score,
            snap.flag,
            snap.reason,
            snap.created_at,
          );
        }

        // Copy guardrail violations with remapped event IDs
        const insertViolation = this.db.prepare(
          `INSERT INTO guardrail_violations (id, session_id, event_id, rule_name, severity, description, action_taken, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const v of violations) {
          const newEventId = eventIdMap.get(v.event_id);
          if (!newEventId) continue;
          insertViolation.run(
            uuid(),
            newSessionId,
            newEventId,
            v.rule_name,
            v.severity,
            v.description,
            v.action_taken,
            v.created_at,
          );
        }
      });

      doFork();

      // 6. Return new session ID
      return { ok: true, value: newSessionId };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  close(): void {
    this.db.close();
  }

  getEventCount(sessionId: string): Result<number> {
    try {
      const row = this.db
        .prepare('SELECT COUNT(*) as count FROM events WHERE session_id = ?')
        .get(sessionId) as { count: number };
      return { ok: true, value: row.count };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  getViolations(sessionId: string): Result<GuardrailViolationRow[]> {
    try {
      const rows = this.db
        .prepare('SELECT * FROM guardrail_violations WHERE session_id = ? ORDER BY created_at ASC')
        .all(sessionId) as GuardrailViolationRow[];
      return { ok: true, value: rows };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  compareSessions(sessionIds: string[]): Result<SessionComparison[]> {
    try {
      const results: SessionComparison[] = [];
      for (const sid of sessionIds) {
        const sResult = this.getSession(sid);
        if (!sResult.ok || !sResult.value) continue;
        const session = sResult.value;

        const statsResult = this.getSessionStats(sid);
        const stats = statsResult.ok
          ? statsResult.value
          : {
              total_events: 0,
              action_count: 0,
              command_count: 0,
              file_count: 0,
              llm_count: 0,
              api_count: 0,
              git_count: 0,
              error_count: 0,
              guardrail_count: 0,
              total_cost_usd: 0,
              total_duration_ms: 0,
            };

        const startMs = new Date(session.started_at).getTime();
        const endMs = session.ended_at ? new Date(session.ended_at).getTime() : Date.now();
        const durationMs = endMs - startMs;

        const files = this.db
          .prepare(
            `
          SELECT DISTINCT json_extract(data, '$.path') as path
          FROM events
          WHERE session_id = ? AND ${inSql(CHANGES_FILE)}
          AND json_extract(data, '$.path') IS NOT NULL
        `,
          )
          .all(sid) as Array<{ path: string }>;

        const byFile = this.getCostByFile(sid);

        results.push({
          session,
          stats,
          durationMs,
          filesChanged: files.map((f) => f.path),
          topCostFiles: byFile.ok
            ? byFile.value.slice(0, 5).map(({ path, cost }) => ({ path, cost }))
            : [],
        });
      }
      return { ok: true, value: results };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }

  getSessionStats(sessionId: string): Result<SessionStats> {
    try {
      const row = this.db
        .prepare(
          `
        SELECT
          COUNT(*) as total_events,
          SUM(CASE WHEN type = 'command' THEN 1 ELSE 0 END) as command_count,
          SUM(CASE WHEN type IN ('file_read','file_write','file_delete','file_rename') THEN 1 ELSE 0 END) as file_count,
          SUM(CASE WHEN type = 'llm_call' THEN 1 ELSE 0 END) as llm_count,
          SUM(CASE WHEN type = 'api_call' THEN 1 ELSE 0 END) as api_count,
          SUM(CASE WHEN type LIKE 'git_%' THEN 1 ELSE 0 END) as git_count,
          SUM(CASE WHEN type = 'error' THEN 1 ELSE 0 END) as error_count,
          SUM(CASE WHEN type IN ('guardrail_trigger','guardrail_block') THEN 1 ELSE 0 END) as guardrail_count,
          COALESCE(SUM(duration_ms), 0) as total_duration_ms
        FROM events WHERE session_id = ?
      `,
        )
        .get(sessionId) as SessionStats;
      const { counts, usage } = this.sessionTotals(sessionId);
      return {
        ok: true,
        value: { ...row, action_count: counts.actions, total_cost_usd: usage.cost_usd ?? 0 },
      };
    } catch (e) {
      return { ok: false, error: e as Error };
    }
  }
}

export interface GlobalStats {
  total_sessions: number;
  active_sessions: number;
  completed_sessions: number;
  aborted_sessions: number;
  total_actions: number;
  /** Only the sessions whose responses were measured: see `measured_sessions`. */
  total_cost_usd: number;
  total_tokens: number;
  cached_tokens: number;
  measured_sessions: number;
  /** Sessions with counts of an older version that were left out or counted once. */
  corrected_sessions: number;
  /** Copies made by a fork: their actions and costs are not counted a second time. */
  copied_sessions: number;
  /** `null` when no session was scored. Never zero for "not measured". */
  avg_drift_score: number | null;
  scored_sessions: number;
  first_session: string | null;
  last_session: string | null;
}

export interface GuardrailViolationRow {
  id: string;
  session_id: string;
  event_id: string;
  rule_name: string;
  severity: string;
  description: string;
  action_taken: string;
  created_at: string;
}

export interface SessionStats {
  total_events: number;
  action_count: number;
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

export interface SessionComparison {
  session: SessionRow;
  stats: SessionStats;
  durationMs: number;
  filesChanged: string[];
  topCostFiles: Array<{ path: string; cost: number }>;
}
