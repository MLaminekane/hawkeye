import { describe, expect, it } from 'vitest';
import type { SessionComparisonData } from '../../api';
import { comparable, METRICS, toCsv, winners } from './metrics';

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
    started_at: '2026-03-29T10:00:00.000Z',
    ended_at: '2026-03-29T10:05:00.000Z',
    status: 'completed',
    total_cost_usd: 1.25,
    total_tokens: 1200,
    total_actions: 12,
    final_drift_score: null,
    developer: null,
    usage: {
      responses: 4,
      tokens: 1200,
      cached_tokens: 900,
      cost_usd: 1.25,
      last_at: null,
      left_out: 0,
      counted_twice: false,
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

  it('compares only finished sessions', () => {
    const live = run('a');
    live.session.status = 'recording';
    expect(comparable([run('a'), run('b')])).toBe(true);
    expect(comparable([run('a'), live])).toBe(false);
  });
});

describe('toCsv', () => {
  it('writes one column for each metric, empty when unknown', () => {
    const [header, row] = toCsv([run('Fix "it", now')]).split('\n');
    expect(header!.split(',')).toHaveLength(6 + METRICS.length);
    expect(row).toContain('"Fix ""it"", now"');
    expect(row!.endsWith('1.25,300000,,2,1,12,5,2,1200,900')).toBe(true);
  });

  it('does not let an objective become a formula', () => {
    expect(toCsv([run('=HYPERLINK("x")')])).toContain(`"'=HYPERLINK(""x"")"`);
  });
});
