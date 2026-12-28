import { describe, expect, it } from 'vitest';
import type { SessionComparisonData } from '../../api';
import { METRICS, toCsv, winners } from './metrics';

const run = (objective: string): SessionComparisonData => ({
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

describe('toCsv', () => {
  it('writes one column for each metric, empty when unknown', () => {
    const [header, row] = toCsv([run('Fix "it", now')]).split('\n');
    expect(header!.split(',')).toHaveLength(6 + METRICS.length);
    expect(row).toContain('"Fix ""it"", now"');
    expect(row!.endsWith('1.25,300000,,2,1,12,5,2,1200')).toBe(true);
  });

  it('does not let an objective become a formula', () => {
    expect(toCsv([run('=HYPERLINK("x")')])).toContain(`"'=HYPERLINK(""x"")"`);
  });
});
