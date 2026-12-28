/** Links the session id of the agent to the Hawkeye session, in `.hawkeye/hook-sessions.json`. */

import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { slidingDriftScore, type Storage } from '@mklamine/hawkeye-core';
import { getDeveloperName } from '../config.js';
import { DEFAULT_MODEL } from './usage.js';

export interface HookSession {
  hawkeyeSessionId: string;
  claudeSessionId: string;
  objective: string;
  startedAt: string;
  lastActivityAt: string;
  eventCount: number;
  totalCostUsd: number;
  driftScores: number[];
  model: string;
  /** Bytes of the transcript already counted. */
  lastJsonlOffset?: number;
  /** Last response counted, because one response can call several tools. */
  lastProcessedMsgId?: string;
}

type Sessions = Record<string, HookSession>;

export const INACTIVITY_MS = 30 * 60 * 1000;
const LOCK_TIMEOUT_MS = 5000;

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function sessionsFile(project: string): string {
  return join(project, '.hawkeye', 'hook-sessions.json');
}

export function readSessions(project: string): Sessions {
  try {
    return JSON.parse(readFileSync(sessionsFile(project), 'utf8')) as Sessions;
  } catch {
    return {};
  }
}

/**
 * Reads, changes and writes the file under one lock. Agents call tools in parallel, so two
 * hooks often run at the same time.
 */
export function withSessions<T>(project: string, change: (sessions: Sessions) => T): T {
  const file = sessionsFile(project);
  const lock = `${file}.lock`;
  mkdirSync(join(project, '.hawkeye'), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        // A lock this old belongs to a process that died.
        const stale = Date.now() - statSync(lock).mtimeMs > LOCK_TIMEOUT_MS;
        if (stale && statSync(lock).isDirectory()) rmdirSync(lock);
        else if (stale) unlinkSync(lock);
      } catch {
        // Another hook released it first.
      }
      if (Date.now() > deadline) throw new Error('hook-sessions.json is locked', { cause: error });
      pause(10);
    }
  }
  try {
    const sessions = readSessions(project);
    const before = JSON.stringify(sessions);
    const result = change(sessions);
    if (JSON.stringify(sessions) !== before) {
      writeFileSync(`${file}.tmp`, JSON.stringify(sessions, null, 2), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    }
    return result;
  } finally {
    rmdirSync(lock);
  }
}

function gitBranch(project: string): string | undefined {
  try {
    return (
      execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: project,
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() || undefined
    );
  } catch {
    return undefined;
  }
}

/** Session prepared by `/new` in the terminal interface. Used once. */
function takePending(project: string): { sessionId?: string; objective?: string } {
  const file = join(project, '.hawkeye', 'pending-session.json');
  if (!existsSync(file)) return {};
  try {
    const pending = JSON.parse(readFileSync(file, 'utf8')) as {
      sessionId?: string;
      objective?: string;
    };
    unlinkSync(file);
    return pending;
  } catch {
    return {};
  }
}

export function openSession(
  project: string,
  agentSession: string,
  storage: Storage,
  agent: string,
  objective?: string,
): HookSession {
  return withSessions(project, (sessions) => {
    closeInactive(sessions, storage);
    const now = new Date();
    const known = sessions[agentSession];
    if (known) {
      known.lastActivityAt = now.toISOString();
      return known;
    }
    const pending = takePending(project);
    const session: HookSession = {
      hawkeyeSessionId: pending.sessionId ?? randomUUID(),
      claudeSessionId: agentSession,
      objective:
        pending.objective ??
        objective ??
        (agent === 'codex' ? 'Codex Session' : 'Claude Code Session'),
      startedAt: now.toISOString(),
      lastActivityAt: now.toISOString(),
      eventCount: 0,
      totalCostUsd: 0,
      driftScores: [],
      model: DEFAULT_MODEL,
    };
    if (!pending.sessionId) {
      storage.createSession({
        id: session.hawkeyeSessionId,
        objective: session.objective,
        startedAt: now,
        status: 'recording',
        metadata: {
          agent,
          model: DEFAULT_MODEL,
          workingDir: project,
          gitBranch: gitBranch(project),
          developer: getDeveloperName(),
        },
        totalCostUsd: 0,
        totalTokens: 0,
        totalActions: 0,
      });
    }
    sessions[agentSession] = session;
    return session;
  });
}

function finish(session: HookSession, storage: Storage, status: 'completed' | 'aborted'): void {
  if (session.driftScores.length > 0)
    storage.updateFinalDriftScore(session.hawkeyeSessionId, slidingDriftScore(session.driftScores));
  storage.endSession(session.hawkeyeSessionId, status);
}

/** Agents do not always say when they leave. */
function closeInactive(sessions: Sessions, storage: Storage): void {
  for (const [id, session] of Object.entries(sessions)) {
    if (Date.now() - Date.parse(session.lastActivityAt) <= INACTIVITY_MS) continue;
    finish(session, storage, 'completed');
    delete sessions[id];
  }
}

export function closeSession(
  project: string,
  agentSession: string,
  storage: Storage,
  status: 'completed' | 'aborted',
): void {
  withSessions(project, (sessions) => {
    const session = sessions[agentSession];
    if (!session) return;
    finish(session, storage, status);
    delete sessions[agentSession];
  });
}
