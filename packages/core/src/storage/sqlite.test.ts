import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { unlinkSync } from 'node:fs';
import { Storage } from './sqlite.js';
import type { AgentSession, TraceEvent } from '../types.js';

const TEST_DB = '/tmp/hawkeye-test.db';

describe('Storage', () => {
  let storage: Storage;

  beforeEach(() => {
    try {
      unlinkSync(TEST_DB);
    } catch {}
    storage = new Storage(TEST_DB);
  });

  afterEach(() => {
    storage.close();
    try {
      unlinkSync(TEST_DB);
    } catch {}
  });

  function makeSession(overrides?: Partial<AgentSession>): AgentSession {
    return {
      id: 'test-session-1',
      objective: 'Fix the auth bug',
      startedAt: new Date('2025-01-01T12:00:00Z'),
      status: 'recording',
      metadata: {
        agent: 'claude-code',
        model: 'claude-sonnet-4-20250514',
        workingDir: '/tmp/project',
      },
      totalCostUsd: 0,
      totalTokens: 0,
      totalActions: 0,
      ...overrides,
    };
  }

  it('creates and retrieves a session', () => {
    const session = makeSession();
    const result = storage.createSession(session);
    expect(result.ok).toBe(true);

    const getResult = storage.getSession('test-session-1');
    expect(getResult.ok).toBe(true);
    if (getResult.ok) {
      expect(getResult.value?.objective).toBe('Fix the auth bug');
      expect(getResult.value?.agent).toBe('claude-code');
      expect(getResult.value?.status).toBe('recording');
    }
  });

  it('lists sessions', () => {
    storage.createSession(makeSession({ id: 'session-a', objective: 'Task A' }));
    storage.createSession(makeSession({ id: 'session-b', objective: 'Task B' }));

    const result = storage.listSessions();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(2);
    }
  });

  it('lists sessions with limit', () => {
    storage.createSession(makeSession({ id: 'session-a' }));
    storage.createSession(makeSession({ id: 'session-b' }));
    storage.createSession(makeSession({ id: 'session-c' }));

    const result = storage.listSessions({ limit: 2 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(2);
    }
  });

  it('inserts and retrieves events', () => {
    storage.createSession(makeSession());

    const event: TraceEvent = {
      id: 'event-1',
      sessionId: 'test-session-1',
      timestamp: new Date('2025-01-01T12:01:00Z'),
      sequence: 1,
      type: 'command',
      data: {
        command: 'git',
        args: ['status'],
        cwd: '/tmp/project',
        exitCode: 0,
        stdout: 'On branch main',
      },
      durationMs: 150,
    };

    const insertResult = storage.insertEvent(event);
    expect(insertResult.ok).toBe(true);

    const eventsResult = storage.getEvents('test-session-1');
    expect(eventsResult.ok).toBe(true);
    if (eventsResult.ok) {
      expect(eventsResult.value).toHaveLength(1);
      expect(eventsResult.value[0].type).toBe('command');
      const data = JSON.parse(eventsResult.value[0].data);
      expect(data.command).toBe('git');
    }
  });

  it('tracks sequence numbers', () => {
    storage.createSession(makeSession());

    expect(storage.getNextSequence('test-session-1')).toBe(1);

    storage.insertEvent({
      id: 'e1',
      sessionId: 'test-session-1',
      timestamp: new Date(),
      sequence: 1,
      type: 'command',
      data: { command: 'ls', args: [], cwd: '/tmp' },
      durationMs: 10,
    });

    expect(storage.getNextSequence('test-session-1')).toBe(2);
  });

  it('ends a session and computes stats', () => {
    storage.createSession(makeSession());

    storage.insertEvent({
      id: 'e1',
      sessionId: 'test-session-1',
      timestamp: new Date(),
      sequence: 1,
      type: 'llm_call',
      data: {
        provider: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        promptTokens: 100,
        completionTokens: 50,
        totalTokens: 150,
        costUsd: 0.005,
        latencyMs: 500,
      },
      durationMs: 500,
      costUsd: 0.005,
    });

    const endResult = storage.endSession('test-session-1', 'completed');
    expect(endResult.ok).toBe(true);

    const session = storage.getSession('test-session-1');
    if (session.ok && session.value) {
      expect(session.value.status).toBe('completed');
      // A response of the model is not an action.
      expect(session.value.total_actions).toBe(0);
      expect(session.value.total_tokens).toBe(150);
      expect(session.value.total_cost_usd).toBeCloseTo(0.005);
      expect(session.value.ended_at).toBeTruthy();
    }
  });

  describe('what the numbers are worth', () => {
    let sequence = 0;
    const add = (type: TraceEvent['type'], data: object, costUsd = 0) =>
      storage.appendEvent({
        id: `event-${++sequence}`,
        sessionId: 'test-session-1',
        timestamp: new Date(),
        type,
        data: data as TraceEvent['data'],
        durationMs: 0,
        costUsd,
      });
    const response = (totalTokens: number, costUsd: number, more: object = {}) =>
      add('llm_call', { model: 'claude-opus-5-6', totalTokens, ...more }, costUsd);
    const session = () => {
      const result = storage.getSession('test-session-1');
      if (!result.ok || !result.value) throw new Error('no session');
      return result.value;
    };
    const stats = () => {
      const result = storage.getGlobalStats();
      if (!result.ok) throw result.error;
      return result.value;
    };
    beforeEach(() => storage.createSession(makeSession()));

    it('has no drift score when nothing was scored', () => {
      expect(stats()).toMatchObject({ avg_drift_score: null, scored_sessions: 0 });
      storage.updateFinalDriftScore('test-session-1', 80);
      expect(stats()).toMatchObject({ avg_drift_score: 80, scored_sessions: 1 });
    });

    it('does not call a session free when its responses were not measured', () => {
      add('command', { command: 'ls' });
      expect(session().usage).toMatchObject({ tokens: null, cost_usd: null, responses: 0 });
      expect(stats()).toMatchObject({ measured_sessions: 0, total_actions: 1 });
    });

    it('gives the tokens, the cost and the model of a session in progress', () => {
      add('command', { command: 'ls' });
      response(1000, 0.5, { cacheReadTokens: 900 });
      expect(session()).toMatchObject({
        status: 'recording',
        model: 'claude-opus-5-6',
        total_actions: 1,
        total_tokens: 1000,
        total_cost_usd: 0.5,
        usage: { responses: 1, tokens: 1000, cached_tokens: 900, cost_usd: 0.5, left_out: 0 },
      });
      expect(stats()).toMatchObject({ total_tokens: 1000, total_cost_usd: 0.5 });
    });

    it('counts once what an older version billed twice', () => {
      add('file_write', { path: 'a.ts' }, 2);
      response(1000, 2);
      expect(session()).toMatchObject({ total_cost_usd: 2, usage: { counted_twice: true } });
      const events = storage.getEvents('test-session-1');
      expect(events.ok && events.value.map((e) => e.cost_usd)).toEqual([0, 2]);
      expect(storage.getCostByFile('test-session-1')).toEqual({
        ok: true,
        value: [{ path: 'a.ts', cost: 2, edits: 1 }],
      });
    });

    it('says how much was recorded, with one meaning for each word', () => {
      add('command', { command: 'ls' });
      add('file_write', { path: 'a.ts' });
      add('file_write', { path: 'a.ts' });
      add('file_rename', { path: 'b.ts', oldPath: 'c.ts' });
      add('guardrail_block', { blockedAction: 'a refused command' });
      add('guardrail_trigger', { severity: 'warn' });
      add('error', { message: 'x' });
      add('decision', { description: 'note' });
      response(1000, 0.5);
      const counts = {
        events: 9,
        actions: 5,
        commands: 1,
        writes: 3,
        files: 2,
        blocked: 1,
        errors: 1,
      };
      expect(session()).toMatchObject({ total_actions: 5, counts });
      storage.endSession('test-session-1', 'completed');
      const compared = storage.compareSessions(['test-session-1']);
      expect(compared.ok && compared.value[0]).toMatchObject({
        session: { counts },
        filesChanged: { length: 2 },
      });
    });

    it('gives the latest events in order, not the first ones', () => {
      for (let i = 1; i <= 30; i++) add('command', { command: `step ${i}` });
      const commands = (options: { limit?: number; last?: number }) => {
        const events = storage.getEvents('test-session-1', options);
        if (!events.ok) throw events.error;
        return events.value.map((e) => (JSON.parse(e.data) as { command: string }).command);
      };
      expect(commands({ last: 3 })).toEqual(['step 28', 'step 29', 'step 30']);
      expect(commands({ limit: 2 })).toEqual(['step 1', 'step 2']);
    });

    it('does not count a copied recording a second time', () => {
      add('command', { command: 'ls' });
      response(1000, 0.5);
      const copy = storage.forkSession('test-session-1', 1_000_000);
      if (!copy.ok) throw copy.error;
      expect(stats()).toMatchObject({
        total_sessions: 2,
        copied_sessions: 1,
        measured_sessions: 1,
        total_actions: 1,
        total_cost_usd: 0.5,
      });
      const row = storage.getSession(copy.value);
      expect(row.ok && row.value).toMatchObject({ forked_from: 'test-session-1' });
      // Without its original, the copy is all that is left.
      storage.deleteSession('test-session-1');
      expect(stats()).toMatchObject({ copied_sessions: 0, total_cost_usd: 0.5 });
    });

    it('says when a model had no price of its own', () => {
      response(1000, 0.5);
      expect(session().usage.guessed_models).toEqual([]);
      response(1000, 0.5, { model: 'some-future-model' });
      expect(session().usage.guessed_models).toEqual(['some-future-model']);
    });

    it('leaves out a transcript that is older than the recording', () => {
      add('file_write', { path: 'a.ts', attributedCostUsd: 77.22 });
      response(136_393_705, 77.22);
      response(1000, 0.5);
      storage.endSession('test-session-1', 'completed');
      expect(session()).toMatchObject({
        total_cost_usd: 0.5,
        total_tokens: 1000,
        usage: { responses: 1, left_out: 1 },
      });
      const events = storage.getEvents('test-session-1');
      expect(events.ok && events.value.map((e) => e.data.includes('"leftOut":true'))).toEqual([
        false,
        true,
        false,
      ]);
      const files = storage.getCostByFile('test-session-1');
      expect(files.ok && files.value[0]!.cost).toBe(0);
      expect(stats()).toMatchObject({ total_cost_usd: 0.5, corrected_sessions: 1 });
    });
  });
});
