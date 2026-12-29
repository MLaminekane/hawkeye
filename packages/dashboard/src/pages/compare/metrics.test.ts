import { describe, expect, it } from 'vitest';
import type { SessionComparisonData } from '../../api';
import { comparable, conditions, METRICS, toCsv, winners } from './metrics';

const run = (
  objective: string,
  usage: Partial<SessionComparisonData['session']['usage']> = {},
): SessionComparisonData => ({
  session: {
    id: 'session-1',
    objective,
    agent: 'codex',
    model: null,
    working_dir: '/tmp/project',
    git_branch: 'main',
    git_commit_before: null,
    started_at: '2026-03-29T10:00:00.000Z',
    ended_at: '2026-03-29T10:05:00.000Z',
    status: 'completed',
    total_cost_usd: 1.25,
    total_tokens: 1200,
    total_actions: 12,
    final_drift_score: null,
    developer: null,
    forked_from: null,
    counts: { events: 24, actions: 12, commands: 5, writes: 3, files: 2, blocked: 2, errors: 1 },
    usage: {
      responses: 4,
      tokens: 1200,
      cached_tokens: 900,
      cost_usd: 1.25,
      last_at: null,
      left_out: 0,
      counted_twice: false,
      guessed_models: [],
      ...usage,
    },
  },
  stats: {
    total_events: 24,
    command_count: 5,
    file_count: 3,
    llm_count: 7,
    api_count: 1,
    git_count: 0,
    error_count: 1,
    guardrail_count: 2,
    total_cost_usd: 1.25,
    total_duration_ms: 300000,
  },
  durationMs: 300000,
  filesChanged: ['a.ts', 'b.ts'],
  topCostFiles: [],
});

describe('winners', () => {
  it('needs two known and different values', () => {
    expect(winners([null, 72, null], 'high')).toEqual([]);
    expect(winners([3, 3], 'low')).toEqual([]);
    expect(winners([0.25, null, 0.1], 'low')).toEqual([2]);
  });

  it('gives every tied winner, and none for a neutral number', () => {
    expect(winners([2, 4, 2], 'low')).toEqual([0, 2]);
    expect(winners([90, 90, 82], 'high')).toEqual([0, 1]);
    expect(winners([1, 2], undefined)).toEqual([]);
  });
});

describe('what was not measured', () => {
  const metric = (id: string) => METRICS.find((m) => m.id === id)!;
  // The columns of the table still hold a zero: that is what older pages showed.
  const unknown = run('b', { responses: 0, tokens: null, cached_tokens: 0, cost_usd: null });

  it('stays unknown, and does not win against a real cost', () => {
    unknown.session.total_cost_usd = 0;
    for (const id of ['cost', 'tokens', 'cached']) expect(metric(id).value(unknown)).toBeNull();
    const costs = [run('a'), unknown].map(metric('cost').value);
    expect(winners(costs, 'low')).toEqual([]);
    expect(toCsv([unknown])).toMatch(/,,300000,,2,1,12,5,2,,$/);
  });

  it('says where each number comes from', () => {
    for (const { id, source } of METRICS) expect(source, id).not.toBe('');
  });

  it('names a best value only for the same finished task in the same project', () => {
    const other = (change: Partial<SessionComparisonData['session']>, objective = 'a') => {
      const made = run(objective);
      Object.assign(made.session, { id: 'session-2' }, change);
      return made;
    };
    const state = (second: SessionComparisonData, id: string, first = run('a')) =>
      conditions([first, second]).find((c) => c.id === id)!.state;

    expect(comparable([run('a'), other({})])).toBe(true);
    for (const [id, second] of [
      ['finished', other({ status: 'recording' })],
      ['task', other({}, 'b')],
      ['project', other({ working_dir: '/tmp/other' })],
      ['separate', other({ forked_from: 'session-1' })],
    ] as const) {
      expect(state(second, id), id).toBe('no');
      expect(comparable([run('a'), second]), id).toBe(false);
    }
    // Two sessions that nobody named do not have the same task for all that.
    const unnamed = 'Claude Code Session';
    expect(state(other({}, unnamed), 'task', run(unnamed))).toBe('unknown');
    expect(comparable([run(unnamed), other({}, unnamed)])).toBe(false);
    // Worth knowing, but it does not forbid the comparison.
    expect(state(other({}), 'start')).toBe('unknown');
    expect(state(other({ git_branch: 'next' }), 'start')).toBe('no');
    expect(comparable([run('a'), other({ git_branch: 'next' })])).toBe(true);
  });
});

describe('toCsv', () => {
  it('writes one column for each metric, empty when unknown', () => {
    const [header, row] = toCsv([run('Fix "it", now')]).split('\n');
    expect(header!.split(',')).toHaveLength(7 + METRICS.length);
    expect(row).toContain('"Fix ""it"", now"');
    expect(row!.endsWith('1.25,300000,,2,1,12,5,2,1200,900')).toBe(true);
  });

  it('does not let an objective become a formula', () => {
    expect(toCsv([run('=HYPERLINK("x")')])).toContain(`"'=HYPERLINK(""x"")"`);
  });
});
