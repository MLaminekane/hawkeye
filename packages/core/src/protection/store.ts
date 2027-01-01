/**
 * State of the guard, shared by every project of this user: `~/.hawkeye/guard.db`.
 *
 * It lives outside the project so that an agent working in a repository, or a repository
 * shipped by someone else, cannot carry its own approvals or erase its own history.
 *
 * The audit log is tamper-evident: entries are chained with a keyed hash and the last
 * position is kept in a second file. Someone with full access to this user account can still
 * replace everything, which is why entries can also be sent to another machine.
 */

import type Database from 'better-sqlite3';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { redact, redactDeep, type FlaggedLine } from './content.js';
import type { Decision, Signal } from './signals.js';
import type { SessionTaint } from './engine.js';
import { openDatabase } from '../storage/open.js';

export function hawkeyeHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.HAWKEYE_HOME || join(homedir(), '.hawkeye');
}

export type AuditKind =
  | 'decision'
  | 'injection'
  | 'approval'
  | 'stop'
  | 'resume'
  | 'policy'
  | 'access'
  | 'mcp'
  | 'result'
  /** Copied from another machine. Its own kind is in `detail`. */
  | 'team'
  /** Seen on this machine, outside of the agents: an incident and what a person answered. */
  | 'machine'
  | 'retention'
  | 'error';

export interface AuditInput {
  kind: AuditKind;
  /** Who acted: an agent, a user name, or `hawkeye`. */
  actor: string;
  project?: string | null;
  session?: string | null;
  agent?: string | null;
  tool?: string | null;
  /** The command, path or address concerned. */
  action?: string | null;
  decision?: Decision | null;
  score?: number | null;
  reason?: string | null;
  signals?: Pick<Signal, 'id' | 'category' | 'score' | 'title' | 'refs' | 'evidence'>[];
  /** Facts that do not fit elsewhere: place, resources, preview, exit code. */
  detail?: Record<string, unknown> | null;
}

export interface AuditEntry extends Required<AuditInput> {
  seq: number;
  time: string;
  hash: string;
}

export interface AuditCheck {
  ok: boolean;
  entries: number;
  /** First entry that does not match, when known. */
  brokenAt: number | null;
  problem: string | null;
}

export type ApprovalScope = 'once' | 'session' | 'always';

export interface ApprovalRequest {
  id: string;
  fingerprint: string;
  project: string;
  session: string;
  agent: string;
  tool: string;
  action: string;
  reason: string;
  score: number;
  created: string;
  status: 'pending' | 'approved' | 'refused' | 'used';
  scope: ApprovalScope | null;
  decidedBy: string | null;
  decidedAt: string | null;
  /** For the governor, and for a deletion that Hawkeye hesitates about. */
  detail: GovernedApproval | null;
  /** People who already said yes, when two are needed. */
  votes: { by: string; at: string }[];
}

/** What a person sees before answering, and what the answer must respect. */
export interface GovernedApproval {
  effect: string;
  environment: string;
  /** How the place was recognised: context, account, workspace… */
  facts: Record<string, string>;
  resources: string[];
  /** Result of the dry run, or why there is none. */
  preview: string;
  /** Said by the agent or its launcher. Never verified. */
  intent: string | null;
  /** Number of different people who must agree. */
  people: number;
  /** Covers one run only, whatever the person chooses. */
  onceOnly: boolean;
  /** Word to type again before a dangerous approval. */
  confirm: string | null;
  /** Asked by the hook, which already refused: nothing waits, the agent has to try again. */
  retry?: boolean;
}

export interface StopOrder {
  /** `*` for everything, otherwise a session id. */
  target: string;
  reason: string;
  by: string;
  time: string;
}

export interface SessionState extends SessionTaint {
  /** Times of recent refusals, in milliseconds. */
  denials?: number[];
  /** Time of the last flagged tool result. */
  injectionAt?: number;
  /** What was flagged, when a person can judge it. `null`: they cannot. */
  injectionLines?: FlaggedLine[] | null;
  cost?: number;
  /** Last multiple of the budget a human accepted. */
  budgetSteps?: number;
  /** Last time a governor shim ran for this session: its shell really uses them. */
  shimAt?: number;
  /** Id of the passport this session first showed. Hiding it later changes nothing. */
  passport?: string;
}

export interface OutboxItem {
  id: number;
  sink: string;
  payload: string;
  attempts: number;
  created: string;
  lastError: string | null;
}

/** One approval covers one exact action: same tool, same arguments, same project. */
export function fingerprint(tool: string, input: unknown, project: string): string {
  const stable = (value: unknown): unknown =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([key]) => key !== 'description' && key !== 'timeout')
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, item]) => [key, stable(item)]),
        )
      : Array.isArray(value)
        ? value.map(stable)
        : value;
  return createHash('sha256')
    .update(JSON.stringify([tool, stable(input), project]))
    .digest('hex');
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS audit (
  seq INTEGER PRIMARY KEY, time TEXT NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL,
  project TEXT, session TEXT, agent TEXT, tool TEXT, action TEXT, decision TEXT,
  score REAL, reason TEXT, signals TEXT NOT NULL, hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_project ON audit(project, seq);
CREATE INDEX IF NOT EXISTS audit_time ON audit(time);
CREATE TABLE IF NOT EXISTS audit_start (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER, hash TEXT);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit
  BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit
  WHEN OLD.seq > COALESCE((SELECT seq FROM audit_start), 0)
  BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, project TEXT NOT NULL, session TEXT NOT NULL,
  agent TEXT NOT NULL, tool TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL,
  score REAL NOT NULL, created TEXT NOT NULL, status TEXT NOT NULL, scope TEXT,
  decided_by TEXT, decided_at TEXT
);
CREATE INDEX IF NOT EXISTS approvals_key ON approvals(fingerprint, status);
CREATE TABLE IF NOT EXISTS stops (target TEXT PRIMARY KEY, reason TEXT NOT NULL, actor TEXT NOT NULL, time TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS trust (key TEXT PRIMARY KEY, hash TEXT NOT NULL, actor TEXT NOT NULL, time TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mcp_tools (
  server TEXT NOT NULL, tool TEXT NOT NULL, hash TEXT NOT NULL, status TEXT NOT NULL,
  detail TEXT, time TEXT NOT NULL, PRIMARY KEY (server, tool)
);
CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sink TEXT NOT NULL, payload TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, created TEXT NOT NULL, last_error TEXT
);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

/** Added in version 2. A missing `detail` is left out of the hash, so older entries still verify. */
const COLUMNS: [table: string, column: string, type: string][] = [
  ['audit', 'detail', 'TEXT'],
  ['approvals', 'detail', 'TEXT'],
  ['approvals', 'votes', 'TEXT'],
];

const SCHEMA_VERSION = 2;
/** Order that blocks every change but lets the agents read. */
const FREEZE = '!changes';
/** A question nobody answered is forgotten after that. */
export const PENDING_LIFETIME = 60 * 60_000;
const ONCE_LIFETIME = 15 * 60_000;

type Row = Record<string, unknown>;

function readApproval(row: Row): ApprovalRequest {
  return {
    ...row,
    detail: row.detail ? (JSON.parse(row.detail as string) as unknown) : null,
    votes: row.votes ? (JSON.parse(row.votes as string) as unknown) : [],
  } as ApprovalRequest;
}

const stopFields = (target: string): Pick<AuditInput, 'session' | 'action'> =>
  target === FREEZE ? { action: 'every change' } : { session: target === '*' ? null : target };

export class GuardStore {
  readonly home: string;
  private readonly db: Database.Database;
  private secret: Buffer | null = null;

  constructor(home = hawkeyeHome()) {
    this.home = home;
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const file = join(home, 'guard.db');
    const isNew = !existsSync(file);
    this.db = openDatabase(file);
    if (isNew) chmodSync(file, 0o600);
    this.db.pragma('synchronous = NORMAL');
    if (this.db.pragma('user_version', { simple: true }) !== SCHEMA_VERSION) {
      this.db
        .transaction(() => {
          this.db.exec(SCHEMA);
          for (const [table, column, type] of COLUMNS) {
            const known = this.db.pragma(`table_info(${table})`) as { name: string }[];
            if (!known.some((c) => c.name === column))
              this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
          }
          this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
        })
        .immediate();
    }
  }

  close(): void {
    this.db.close();
  }

  // ── Audit log ──

  private key(): Buffer {
    if (this.secret) return this.secret;
    const file = join(this.home, 'audit.key');
    if (!existsSync(file)) {
      try {
        writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
      } catch (error) {
        // Another process created it first.
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    this.secret = Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
    if (this.secret.length !== 32) throw new Error('audit.key is damaged');
    return this.secret;
  }

  private chain(previous: string, row: Row): string {
    const { hash: _hash, ...content } = row;
    if (content.detail === null) delete content.detail;
    return createHmac('sha256', this.key())
      .update(previous)
      .update(JSON.stringify(Object.entries(content).sort(([a], [b]) => (a < b ? -1 : 1))))
      .digest('hex');
  }

  append(input: AuditInput): number {
    return this.db
      .transaction(() => {
        const last = (this.db
          .prepare('SELECT seq, hash FROM audit ORDER BY seq DESC LIMIT 1')
          .get() ??
          this.db.prepare('SELECT seq, hash FROM audit_start').get() ?? { seq: 0, hash: '' }) as {
          seq: number;
          hash: string;
        };
        const row: Row = {
          seq: last.seq + 1,
          time: new Date().toISOString(),
          kind: input.kind,
          actor: input.actor,
          project: input.project ?? null,
          session: input.session ?? null,
          agent: input.agent ?? null,
          tool: input.tool ?? null,
          action: input.action ? redact(input.action).slice(0, 2000) : null,
          decision: input.decision ?? null,
          score: input.score ?? null,
          reason: input.reason ? redact(input.reason).slice(0, 1000) : null,
          signals: JSON.stringify(redactDeep(input.signals ?? [])),
          detail: input.detail ? JSON.stringify(redactDeep(input.detail)) : null,
        };
        row.hash = this.chain(last.hash, row);
        this.db
          .prepare(
            `INSERT INTO audit (seq, time, kind, actor, project, session, agent, tool, action, decision,
             score, reason, signals, detail, hash) VALUES (@seq, @time, @kind, @actor, @project, @session,
             @agent, @tool, @action, @decision, @score, @reason, @signals, @detail, @hash)`,
          )
          .run(row);
        this.writeHead(row.seq as number, row.hash as string);
        return row.seq as number;
      })
      .immediate();
  }

  private writeHead(seq: number, hash: string): void {
    const file = join(this.home, 'audit.head');
    writeFileSync(`${file}.tmp`, JSON.stringify({ seq, hash }), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  verify(): AuditCheck {
    // Under the write lock, so a hook cannot append between the two readings.
    return this.db.transaction(() => this.check()).immediate();
  }

  private check(): AuditCheck {
    const start = this.db.prepare('SELECT seq, hash FROM audit_start').get() as
      { seq: number; hash: string } | undefined;
    let previous = start?.hash ?? '';
    let expected = (start?.seq ?? 0) + 1;
    let entries = 0;
    const fail = (problem: string, brokenAt: number | null): AuditCheck => ({
      ok: false,
      entries,
      brokenAt,
      problem,
    });
    for (const row of this.db
      .prepare('SELECT * FROM audit ORDER BY seq')
      .iterate() as Iterable<Row>) {
      if (row.seq !== expected) return fail(`Entry ${expected} is missing`, expected);
      if (this.chain(previous, row) !== row.hash)
        return fail(`Entry ${expected} was changed`, expected);
      previous = row.hash as string;
      expected++;
      entries++;
    }
    const headFile = join(this.home, 'audit.head');
    if (!existsSync(headFile)) {
      return entries === 0 && !start
        ? { ok: true, entries, brokenAt: null, problem: null }
        : fail('The position file audit.head is missing', null);
    }
    let head: { seq?: number; hash?: string };
    try {
      head = JSON.parse(readFileSync(headFile, 'utf8')) as typeof head;
    } catch {
      return fail('The position file audit.head is damaged', null);
    }
    if (head.seq !== expected - 1 || head.hash !== previous)
      return fail(
        `The last entries were removed: expected ${head.seq}, found ${expected - 1}`,
        expected,
      );
    return { ok: true, entries, brokenAt: null, problem: null };
  }

  entries(
    filter: {
      project?: string;
      session?: string;
      kind?: AuditKind;
      decisions?: Decision[];
      since?: string;
      after?: number;
      before?: number;
      limit?: number;
      ascending?: boolean;
      /** Leaves out allowed actions. */
      notable?: boolean;
    } = {},
  ): AuditEntry[] {
    const where: string[] = [];
    const values: unknown[] = [];
    const add = (sql: string, ...value: unknown[]): void => {
      where.push(sql);
      values.push(...value);
    };
    if (filter.project) add('project = ?', filter.project);
    if (filter.session) add('session = ?', filter.session);
    if (filter.kind) add('kind = ?', filter.kind);
    if (filter.decisions?.length)
      add(`decision IN (${filter.decisions.map(() => '?').join(',')})`, ...filter.decisions);
    if (filter.notable) add(`NOT (kind IN ('decision', 'team') AND decision IS 'allow')`);
    if (filter.since) add('time >= ?', filter.since);
    if (filter.after !== undefined) add('seq > ?', filter.after);
    if (filter.before !== undefined) add('seq < ?', filter.before);
    const rows = this.db
      .prepare(
        `SELECT * FROM audit ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY seq ${filter.ascending ? 'ASC' : 'DESC'} LIMIT ?`,
      )
      .all(...values, Math.min(filter.limit ?? 100, 10_000)) as Row[];
    return rows.map(
      (row) =>
        ({
          ...row,
          signals: JSON.parse(row.signals as string) as unknown,
          detail: row.detail ? (JSON.parse(row.detail as string) as unknown) : null,
        }) as AuditEntry,
    );
  }

  /** Remembers that an agent worked in this project. Writes at most once an hour. */
  seen(project: string): void {
    const key = `project:${project}`;
    if (Date.now() - Number(this.get(key) ?? 0) > 60 * 60_000) this.set(key, String(Date.now()));
  }

  /** Projects where an agent worked since that time, latest first. */
  projects(since: number): string[] {
    const rows = this.db
      .prepare(
        `SELECT substr(key, 9) AS project FROM kv
         WHERE key LIKE 'project:%' AND CAST(value AS INTEGER) >= ?
         ORDER BY CAST(value AS INTEGER) DESC`,
      )
      .all(since) as { project: string }[];
    return rows.map((r) => r.project);
  }

  summary(
    since: string,
    project?: string,
  ): {
    allowed: number;
    asked: number;
    denied: number;
    injections: number;
    byCategory: Record<string, number>;
  } {
    const scope = project ? 'AND project = ?' : '';
    const values = project ? [since, project] : [since];
    const rows = this.db
      .prepare(
        `SELECT IIF(kind = 'team', json_extract(detail, '$.kind'), kind) AS what, decision, COUNT(*) AS n
         FROM audit WHERE time >= ? ${scope} GROUP BY what, decision`,
      )
      .all(...values) as { what: string | null; decision: string | null; n: number }[];
    const count = (kind: string, decision?: Decision): number =>
      rows
        .filter((r) => r.what === kind && (decision === undefined || r.decision === decision))
        .reduce((total, r) => total + r.n, 0);
    const byCategory: Record<string, number> = {};
    const categories = this.db
      .prepare(
        `SELECT json_extract(signals, '$[0].category') AS category, COUNT(*) AS n FROM audit
         WHERE time >= ? ${scope} AND kind = 'decision' AND decision != 'allow' GROUP BY category`,
      )
      .all(...values) as { category: string | null; n: number }[];
    for (const { category, n } of categories) if (category) byCategory[category] = n;
    return {
      allowed: count('decision', 'allow'),
      asked: count('decision', 'ask'),
      denied: count('decision', 'deny'),
      injections: count('injection'),
      byCategory,
    };
  }

  /** Governed commands that ran and could change something. */
  changesSince(since: string, agent?: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM audit WHERE time >= ? AND kind = 'result'
         AND (? IS NULL OR agent = ?)`,
      )
      .get(since, agent ?? null, agent ?? null) as { n: number };
    return row.n;
  }

  /** Drops entries older than `before` and keeps the chain verifiable from there. */
  prune(before: string, actor: string): number {
    const cut = this.db
      .prepare('SELECT seq, hash FROM audit WHERE time < ? ORDER BY seq DESC LIMIT 1')
      .get(before) as { seq: number; hash: string } | undefined;
    this.db.prepare('DELETE FROM sessions WHERE updated < ?').run(Date.parse(before));
    this.db
      .prepare(
        `DELETE FROM approvals WHERE created < ? AND NOT (status = 'approved' AND scope = 'always')`,
      )
      .run(before);
    if (!cut) return 0;
    const removed = this.db
      .transaction(() => {
        this.db
          .prepare(
            'INSERT INTO audit_start VALUES (1, @seq, @hash) ON CONFLICT(id) DO UPDATE SET seq = @seq, hash = @hash',
          )
          .run(cut);
        return this.db.prepare('DELETE FROM audit WHERE seq <= ?').run(cut.seq).changes;
      })
      .immediate();
    this.append({
      kind: 'retention',
      actor,
      reason: `${removed} entries before ${before} removed`,
    });
    return removed;
  }

  // ── Session state ──

  session(id: string): SessionState {
    const row = this.db.prepare('SELECT data FROM sessions WHERE id = ?').get(id) as
      { data: string } | undefined;
    return row ? (JSON.parse(row.data) as SessionState) : {};
  }

  updateSession(id: string, change: (state: SessionState) => SessionState): SessionState {
    return this.db
      .transaction(() => {
        const next = change(this.session(id));
        this.db
          .prepare(
            `INSERT INTO sessions VALUES (@id, @data, @now)
             ON CONFLICT(id) DO UPDATE SET data = @data, updated = @now`,
          )
          .run({ id, data: JSON.stringify(next), now: Date.now() });
        return next;
      })
      .immediate();
  }

  // ── Approvals ──

  /** Records an action that waits for a human. The same action is listed once. */
  requestApproval(
    request: Omit<
      ApprovalRequest,
      'id' | 'created' | 'status' | 'scope' | 'decidedBy' | 'decidedAt' | 'detail' | 'votes'
    > & { detail?: GovernedApproval },
  ): string {
    const known = this.db
      .prepare(
        // One that got no answer in time cannot be answered any more: ask again.
        `SELECT id FROM approvals
         WHERE fingerprint = ? AND session = ? AND status = 'pending' AND created >= ?`,
      )
      .get(
        request.fingerprint,
        request.session,
        new Date(Date.now() - PENDING_LIFETIME).toISOString(),
      ) as { id: string } | undefined;
    if (known) return known.id;
    const id = randomUUID().slice(0, 8);
    this.db
      .prepare(
        `INSERT INTO approvals (id, fingerprint, project, session, agent, tool, action, reason, score, created, status, detail)
         VALUES (@id, @fingerprint, @project, @session, @agent, @tool, @action, @reason, @score, @created, 'pending', @detail)`,
      )
      .run({
        ...request,
        action: redact(request.action).slice(0, 2000),
        reason: redact(request.reason).slice(0, 1000),
        detail: request.detail ? JSON.stringify(redactDeep(request.detail)) : null,
        id,
        created: new Date().toISOString(),
      });
    return id;
  }

  approvals(status?: ApprovalRequest['status'], limit = 100): ApprovalRequest[] {
    const since = new Date(Date.now() - PENDING_LIFETIME).toISOString();
    const rows = this.db
      .prepare(
        `SELECT id, fingerprint, project, session, agent, tool, action, reason, score, created,
                status, scope, decided_by AS decidedBy, decided_at AS decidedAt, detail, votes
         FROM approvals
         WHERE (@status IS NULL OR status = @status) AND (status != 'pending' OR created >= @since)
         ORDER BY created DESC LIMIT @limit`,
      )
      .all({ status: status ?? null, since, limit }) as Row[];
    return rows.map(readApproval);
  }

  /** Requests that are over, latest first. One still `pending` here got no answer in time. */
  closedApprovals(limit = 100): ApprovalRequest[] {
    const rows = this.db
      .prepare(
        `SELECT id, fingerprint, project, session, agent, tool, action, reason, score, created,
                status, scope, decided_by AS decidedBy, decided_at AS decidedAt, detail, votes
         FROM approvals WHERE status != 'pending' OR created < ?
         ORDER BY COALESCE(decided_at, created) DESC LIMIT ?`,
      )
      .all(new Date(Date.now() - PENDING_LIFETIME).toISOString(), limit) as Row[];
    return rows.map(readApproval);
  }

  approval(id: string): ApprovalRequest | null {
    const row = this.db
      .prepare(
        `SELECT id, fingerprint, project, session, agent, tool, action, reason, score, created,
                status, scope, decided_by AS decidedBy, decided_at AS decidedAt, detail, votes
         FROM approvals WHERE id = ?`,
      )
      .get(id) as Row | undefined;
    return row ? readApproval(row) : null;
  }

  /** Last time a person refused this exact action, in milliseconds. */
  refusedAt(key: string): number | null {
    const row = this.db
      .prepare(
        `SELECT MAX(decided_at) AS at FROM approvals WHERE fingerprint = ? AND status = 'refused'`,
      )
      .get(key) as { at: string | null };
    return row.at ? Date.parse(row.at) : null;
  }

  /**
   * Records the answer of a person. When two people are needed, the first yes is only a vote: the
   * request stays pending until somebody else agrees.
   */
  decide(
    id: string,
    approve: boolean,
    scope: ApprovalScope,
    by: string,
    /** Where the person answered, when it was not on this machine. */
    where = '',
  ): ApprovalRequest | null {
    return this.db.transaction(() => this.answer(id, approve, scope, by, where)).immediate();
  }

  /** Closes a request that was answered on the machine it came from. */
  settle(id: string, status: 'used' | 'refused', by: string | null): void {
    this.db
      .prepare(
        `UPDATE approvals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'`,
      )
      .run(status, by, new Date().toISOString(), id);
  }

  private answer(
    id: string,
    approve: boolean,
    wanted: ApprovalScope,
    by: string,
    where: string,
  ): ApprovalRequest | null {
    const request = this.approvals('pending').find((r) => r.id === id);
    if (!request) return null;
    const scope = request.detail?.onceOnly ? 'once' : wanted;
    if (approve && (request.detail?.people ?? 1) > 1) {
      const votes = request.votes.some((v) => v.by === by)
        ? request.votes
        : [...request.votes, { by, at: new Date().toISOString() }];
      this.db.prepare('UPDATE approvals SET votes = ? WHERE id = ?').run(JSON.stringify(votes), id);
      if (votes.length < request.detail!.people) {
        if (votes.length > request.votes.length)
          this.append({
            kind: 'approval',
            actor: by,
            project: request.project,
            session: request.session,
            agent: request.agent,
            tool: request.tool,
            action: request.action,
            reason: `Agreed${where}, ${votes.length} of ${request.detail!.people} people`,
            detail: { approval: id },
          });
        return { ...request, votes };
      }
      by = votes.map((v) => v.by).join(' and ');
    }
    this.db
      .prepare(
        `UPDATE approvals SET status = ?, scope = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'`,
      )
      .run(
        approve ? 'approved' : 'refused',
        approve ? scope : null,
        by,
        new Date().toISOString(),
        id,
      );
    this.append({
      kind: 'approval',
      actor: by,
      project: request.project,
      session: request.session,
      agent: request.agent,
      tool: request.tool,
      action: request.action,
      decision: approve ? 'allow' : 'deny',
      reason: approve ? `Approved (${scope})${where}` : `Refused${where}`,
      ...(request.detail ? { detail: { approval: id } } : {}),
    });
    return { ...request, status: approve ? 'approved' : 'refused' };
  }

  /**
   * Looks for a valid approval of this exact action, and uses it up when it covers one run. A
   * project and the account can both have the hook: `call` names the run, so that the second one
   * finds the same yes.
   */
  consumeApproval(
    key: string,
    session: string,
    lifetime = ONCE_LIFETIME,
    call?: string,
  ): ApprovalScope | null {
    const run = call && `call:used:${session}:${call}:${key}`;
    return this.db
      .transaction(() => {
        if (run && this.get(run)) return 'once';
        const row = this.db
          .prepare(
            `SELECT id, scope FROM approvals WHERE fingerprint = @key AND status = 'approved' AND (
               scope = 'always' OR (scope = 'session' AND session = @session)
               OR (scope = 'once' AND session = @session AND decided_at >= @since))
             ORDER BY CASE scope WHEN 'always' THEN 0 WHEN 'session' THEN 1 ELSE 2 END LIMIT 1`,
          )
          .get({ key, session, since: new Date(Date.now() - lifetime).toISOString() }) as
          { id: string; scope: ApprovalScope } | undefined;
        if (!row) return null;
        if (row.scope === 'once') {
          this.db.prepare(`UPDATE approvals SET status = 'used' WHERE id = ?`).run(row.id);
          if (run) this.first(run);
        }
        return row.scope;
      })
      .immediate();
  }

  revoke(id: string, by: string): boolean {
    const done =
      this.db
        .prepare(
          `UPDATE approvals SET status = 'refused', scope = NULL WHERE id = ? AND status = 'approved'`,
        )
        .run(id).changes > 0;
    if (done)
      this.append({ kind: 'approval', actor: by, action: id, reason: 'Approval withdrawn' });
    return done;
  }

  // ── Emergency stop ──

  stop(target: string, reason: string, by: string): void {
    this.db
      .prepare(
        `INSERT INTO stops VALUES (?, ?, ?, ?)
         ON CONFLICT(target) DO UPDATE SET reason = excluded.reason, actor = excluded.actor, time = excluded.time`,
      )
      .run(target, reason, by, new Date().toISOString());
    this.append({ kind: 'stop', actor: by, ...stopFields(target), reason });
  }

  resume(target: string, by: string): boolean {
    const done = this.db.prepare('DELETE FROM stops WHERE target = ?').run(target).changes > 0;
    if (done) this.append({ kind: 'resume', actor: by, ...stopFields(target) });
    return done;
  }

  stops(): StopOrder[] {
    return this.db
      .prepare(
        'SELECT target, reason, actor AS by, time FROM stops WHERE target != ? ORDER BY time DESC',
      )
      .all(FREEZE) as StopOrder[];
  }

  // ── Freeze: agents can look, not change ──

  freeze(reason: string, by: string): void {
    this.stop(FREEZE, reason, by);
  }

  unfreeze(by: string): boolean {
    return this.resume(FREEZE, by);
  }

  frozen(): StopOrder | null {
    return (
      (this.db
        .prepare('SELECT target, reason, actor AS by, time FROM stops WHERE target = ?')
        .get(FREEZE) as StopOrder | undefined) ?? null
    );
  }

  stopped(session: string): StopOrder | null {
    return (
      (this.db
        .prepare(
          `SELECT target, reason, actor AS by, time FROM stops WHERE target IN ('*', ?) LIMIT 1`,
        )
        .get(session) as StopOrder | undefined) ?? null
    );
  }

  // ── Trusted settings ──

  /** Settings that lower the protection only count once a human accepted this exact version. */
  trust(key: string, hash: string, by: string): void {
    if (this.isTrusted(key, hash)) return;
    this.db
      .prepare(
        `INSERT INTO trust VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET hash = excluded.hash, actor = excluded.actor, time = excluded.time`,
      )
      .run(key, hash, by, new Date().toISOString());
    this.append({ kind: 'policy', actor: by, project: key, reason: 'Protection settings trusted' });
  }

  isTrusted(key: string, hash: string): boolean {
    return (
      this.db.prepare('SELECT 1 FROM trust WHERE key = ? AND hash = ?').get(key, hash) !== undefined
    );
  }

  // ── MCP tool definitions ──

  mcpTool(
    server: string,
    tool: string,
  ): { hash: string; status: string; detail: string | null } | null {
    return (
      (this.db
        .prepare('SELECT hash, status, detail FROM mcp_tools WHERE server = ? AND tool = ?')
        .get(server, tool) as
        { hash: string; status: string; detail: string | null } | undefined) ?? null
    );
  }

  mcpTools(): {
    server: string;
    tool: string;
    hash: string;
    status: string;
    detail: string | null;
    time: string;
  }[] {
    return this.db.prepare('SELECT * FROM mcp_tools ORDER BY server, tool').all() as ReturnType<
      GuardStore['mcpTools']
    >;
  }

  saveMcpTool(
    server: string,
    tool: string,
    hash: string,
    status: string,
    detail: string | null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO mcp_tools VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(server, tool) DO UPDATE
         SET hash = excluded.hash, status = excluded.status, detail = excluded.detail, time = excluded.time`,
      )
      .run(server, tool, hash, status, detail, new Date().toISOString());
  }

  // ── Alerts waiting to be sent ──

  enqueue(sink: string, payload: unknown): void {
    this.db
      .prepare('INSERT INTO outbox (sink, payload, next_at, created) VALUES (?, ?, ?, ?)')
      .run(sink, JSON.stringify(redactDeep(payload)), Date.now(), new Date().toISOString());
  }

  /** Takes messages that are due. They stay hidden for a minute, so two senders never race. */
  claimOutbox(limit = 20): OutboxItem[] {
    return this.db
      .transaction(() => {
        const items = this.db
          .prepare(
            `SELECT id, sink, payload, attempts, created, last_error AS lastError FROM outbox
             WHERE next_at <= ? ORDER BY id LIMIT ?`,
          )
          .all(Date.now(), limit) as OutboxItem[];
        const hide = this.db.prepare('UPDATE outbox SET next_at = ? WHERE id = ?');
        for (const item of items) hide.run(Date.now() + 60_000, item.id);
        return items;
      })
      .immediate();
  }

  sent(id: number): void {
    this.db.prepare('DELETE FROM outbox WHERE id = ?').run(id);
  }

  /** Waits longer after each failure, up to six hours. Gives up after three days. */
  failed(item: OutboxItem, error: string): void {
    if (Date.now() - Date.parse(item.created) > 3 * 24 * 60 * 60_000) {
      this.sent(item.id);
      this.append({
        kind: 'error',
        actor: 'hawkeye',
        reason: `Alert dropped after 3 days: ${error}`,
      });
      return;
    }
    const wait = Math.min(30_000 * 2 ** item.attempts, 6 * 60 * 60_000);
    this.db
      .prepare(
        'UPDATE outbox SET attempts = attempts + 1, next_at = ?, last_error = ? WHERE id = ?',
      )
      .run(Date.now() + wait, redact(error).slice(0, 300), item.id);
  }

  outboxSize(): { waiting: number; failing: number } {
    return this.db
      .prepare('SELECT COUNT(*) AS waiting, COALESCE(SUM(attempts > 0), 0) AS failing FROM outbox')
      .get() as { waiting: number; failing: number };
  }

  // ── Values an agent must not change ──

  /** Stores a value with a keyed hash, so that a change made behind our back is noticed. */
  seal(key: string, value: string): void {
    this.set(key, JSON.stringify({ value, seal: this.sealOf(key, value) }));
  }

  /** `null` when it was never stored. Throws when it was changed. */
  unseal(key: string): string | null {
    const raw = this.get(key);
    if (raw === null) return null;
    let stored: { value?: unknown; seal?: unknown } = {};
    try {
      stored = JSON.parse(raw) as typeof stored;
    } catch {
      // Reported below.
    }
    if (typeof stored.value !== 'string' || stored.seal !== this.sealOf(key, stored.value))
      throw new Error(`${key} was changed outside Hawkeye`);
    return stored.value;
  }

  /** Stores a secret so that a copy of the database alone does not show it. */
  lock(key: string, value: string): void {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.lockKey(), iv).setAAD(Buffer.from(key));
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    this.set(key, Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64'));
  }

  /** `null` when it was never stored. Throws when it was changed. */
  unlock(key: string): string | null {
    const raw = this.get(key);
    if (raw === null) return null;
    try {
      const all = Buffer.from(raw, 'base64');
      const open = createDecipheriv('aes-256-gcm', this.lockKey(), all.subarray(0, 12), {
        authTagLength: 16,
      })
        .setAAD(Buffer.from(key))
        .setAuthTag(all.subarray(12, 28));
      return Buffer.concat([open.update(all.subarray(28)), open.final()]).toString('utf8');
    } catch {
      throw new Error(`${key} was changed outside Hawkeye`);
    }
  }

  private lockKey(): Buffer {
    return createHmac('sha256', this.key()).update('hawkeye locked values').digest();
  }

  private sealOf(key: string, value: string): string {
    return createHmac('sha256', this.key())
      .update(JSON.stringify([key, value]))
      .digest('hex');
  }

  // ── Small values ──

  get(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as
      { value: string } | undefined;
    return row?.value ?? null;
  }

  list(prefix: string): { key: string; value: string }[] {
    return this.db
      .prepare('SELECT key, value FROM kv WHERE substr(key, 1, ?) = ? ORDER BY key')
      .all(prefix.length, prefix) as { key: string; value: string }[];
  }

  forget(key: string): void {
    this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
  }

  /** Drops questions nobody answered and old answers about packages. */
  sweep(): void {
    const old = Date.now() - 24 * 60 * 60_000;
    this.db
      .prepare(
        `DELETE FROM kv WHERE (key LIKE 'asked:%' OR key LIKE 'call:%') AND CAST(value AS INTEGER) < ?`,
      )
      .run(old);
    this.db
      .prepare(`DELETE FROM kv WHERE key LIKE 'osv:%' AND json_extract(value, '$.at') < ?`)
      .run(old - 29 * 24 * 60 * 60_000);
    this.db
      .prepare(`DELETE FROM kv WHERE key LIKE 'offer:%' AND json_extract(value, '$.at') < ?`)
      .run(old);
  }

  /** True for the first one who says it, when several hooks see the same call. */
  first(key: string): boolean {
    return (
      this.db.prepare('INSERT OR IGNORE INTO kv VALUES (?, ?)').run(key, String(Date.now()))
        .changes > 0
    );
  }

  set(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO kv VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }
}
