/** Writes what the agent did to `.hawkeye/traces.db`. Problems here never affect a decision. */

import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  ensureLlmOtelContext,
  guardrailEventData,
  redactDeep,
  scoreHeuristic,
  slidingDriftScore,
  Storage,
  type DriftFlag,
  type EventType,
  type GuardrailViolation,
  type LlmEvent,
  type TraceEvent,
} from '@mklamine/hawkeye-core';
import { describeAction, type Verdict } from '../guard.js';
import { eventData, eventType, type HookCall, type HookData } from './events.js';
import { withSessions, type HookSession } from './sessions.js';
import { readClaudeCodeUsage } from './usage.js';

const DRIFT_CHECK_EVERY = 5;

export function openTraces(project: string): Storage {
  mkdirSync(join(project, '.hawkeye'), { recursive: true, mode: 0o700 });
  return new Storage(join(project, '.hawkeye', 'traces.db'));
}

export function addEvent(
  storage: Storage,
  session: HookSession,
  type: EventType,
  data: Record<string, unknown>,
  extra: { costUsd?: number; durationMs?: number } = {},
): string {
  const id = randomUUID();
  const result = storage.appendEvent({
    id,
    sessionId: session.hawkeyeSessionId,
    timestamp: new Date(),
    type,
    data: redactDeep(data) as unknown as TraceEvent['data'],
    durationMs: extra.durationMs ?? 0,
    costUsd: extra.costUsd ?? 0,
  });
  if (!result.ok) throw result.error;
  return id;
}

/** A lifecycle step shown in the timeline. */
export function addNote(
  storage: Storage,
  session: HookSession,
  description: string,
  detail: Record<string, unknown>,
): void {
  addEvent(storage, session, 'decision', {
    description,
    reasoning: JSON.stringify(detail).slice(0, 8000),
    alternatives: [],
  });
}

/** An action the guard refused, so it never ran. */
export function recordBlock(
  storage: Storage,
  session: HookSession,
  call: HookCall,
  { evaluation, reason }: Verdict,
): void {
  const signals = [...(evaluation?.signals ?? [])].sort((a, b) => b.score - a.score);
  const violation: GuardrailViolation = {
    ruleName: signals[0]?.id ?? 'session_stopped',
    severity: 'block',
    description: signals.map((signal) => signal.title).join('; ') || (reason.split('\n')[0] ?? ''),
    actionTaken: 'blocked',
  };
  const eventId = addEvent(
    storage,
    session,
    'guardrail_block',
    guardrailEventData(violation, describeAction(call.tool, call.input), eventType(call)),
  );
  storage.insertGuardrailViolation(session.hawkeyeSessionId, eventId, violation);
}

export interface Recorded {
  costUsd: number;
  drift: { score: number; flag: DriftFlag; reason: string } | null;
}

export function recordToolCall(
  project: string,
  storage: Storage,
  session: HookSession,
  call: HookCall,
  output: string,
  data: HookData,
  options: { cwd: string; failed: boolean; agent: string },
): Recorded {
  const durationMs = Number(data.duration_ms ?? 0) || 0;

  // Counted under the lock: tools of one response finish together and would all bill it.
  const usage = withSessions(project, (sessions) => {
    const tracked = sessions[session.claudeSessionId];
    if (!tracked || options.agent !== 'claude-code') return null;
    const read = readClaudeCodeUsage(
      session.claudeSessionId,
      tracked.lastJsonlOffset ?? 0,
      typeof data.transcript_path === 'string' ? data.transcript_path : undefined,
    );
    if (!read) return null;
    const counted = read.messageId !== null && read.messageId === tracked.lastProcessedMsgId;
    tracked.lastJsonlOffset = read.newOffset;
    if (read.messageId) tracked.lastProcessedMsgId = read.messageId;
    if (counted || read.costUsd === 0) return null;
    tracked.totalCostUsd += read.costUsd;
    tracked.model = read.model;
    return read;
  });
  const costUsd = usage?.costUsd ?? 0;

  const eventId = addEvent(
    storage,
    session,
    eventType(call),
    { ...eventData(call, output, options), attributedCostUsd: costUsd },
    { durationMs },
  );
  if (options.failed)
    addEvent(storage, session, 'error', {
      message: `${call.tool || 'Tool'} failed`,
      stderr: output.slice(0, 4096),
      source: call.tool === 'Bash' ? 'command' : 'agent',
      relatedEventId: eventId,
    });

  if (usage) {
    const input = usage.inputTokens + usage.cacheCreateTokens + usage.cacheReadTokens;
    const llm = ensureLlmOtelContext(
      {
        semanticConvention: 'opentelemetry.gen_ai',
        operationName: 'chat',
        conversationId: session.hawkeyeSessionId,
        provider: 'anthropic',
        model: usage.model,
        requestModel: usage.model,
        responseModel: usage.model,
        promptTokens: input,
        completionTokens: usage.outputTokens,
        totalTokens: input + usage.outputTokens,
        inputTokens: input,
        outputTokens: usage.outputTokens,
        cacheCreationInputTokens: usage.cacheCreateTokens,
        cacheReadInputTokens: usage.cacheReadTokens,
        cacheCreateTokens: usage.cacheCreateTokens,
        cacheReadTokens: usage.cacheReadTokens,
        costUsd,
        latencyMs: 0,
        usageSource: 'real',
      } as LlmEvent,
      { sessionId: session.hawkeyeSessionId },
    );
    addEvent(storage, session, 'llm_call', llm as unknown as Record<string, unknown>, { costUsd });
  }

  const count = withSessions(project, (sessions) => {
    const tracked = sessions[session.claudeSessionId];
    if (!tracked) return 0;
    tracked.lastActivityAt = new Date().toISOString();
    return ++tracked.eventCount;
  });
  const due = count > 0 && count % DRIFT_CHECK_EVERY === 0;
  return { costUsd, drift: due ? checkDrift(project, storage, session, eventId) : null };
}

function checkDrift(
  project: string,
  storage: Storage,
  session: HookSession,
  eventId: string,
): Recorded['drift'] {
  const events = storage.getEvents(session.hawkeyeSessionId, { limit: 20 });
  if (!events.ok || events.value.length < 3) return null;
  const result = scoreHeuristic(
    events.value.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      timestamp: new Date(row.timestamp),
      sequence: row.sequence,
      type: row.type as EventType,
      data: JSON.parse(row.data) as TraceEvent['data'],
      durationMs: row.duration_ms,
      costUsd: row.cost_usd,
    })),
    { objective: session.objective, workingDir: project },
  );
  const score = withSessions(project, (sessions) => {
    const tracked = sessions[session.claudeSessionId];
    const scores = [...(tracked?.driftScores ?? []), result.score].slice(-50);
    if (tracked) tracked.driftScores = scores;
    return slidingDriftScore(scores);
  });
  storage.insertDriftSnapshot(session.hawkeyeSessionId, eventId, {
    score,
    flag: result.flag,
    reason: result.reason,
    suggestion: null,
    source: 'heuristic',
  });
  storage.updateEventDrift(eventId, score, result.flag);
  return { score, flag: result.flag, reason: result.reason };
}
