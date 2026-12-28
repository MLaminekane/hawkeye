import { expect, it } from 'vitest';
import type { AuditEntry } from '../protection/store.js';
import { summarize, writeReport } from './report.js';

let seq = 0;
const entry = (more: Partial<AuditEntry>, second = 0): AuditEntry => ({
  seq: ++seq,
  time: new Date(Date.UTC(2026, 0, 5, 10, 0, second)).toISOString(),
  hash: '',
  kind: 'decision',
  actor: 'claude',
  agent: 'claude',
  project: '/p',
  session: 's',
  tool: 'kubectl',
  action: 'kubectl delete ns web',
  decision: null,
  score: null,
  reason: null,
  signals: [],
  detail: null,
  ...more,
});
const place = { effect: 'destructive', environment: 'production' };

const week = (): AuditEntry[] => [
  entry({ decision: 'allow', detail: { run: 'a', effect: 'read' } }),
  entry({ decision: 'ask', detail: { run: 'b', approval: 'q1', ...place } }, 0),
  entry({ kind: 'approval', actor: 'lea', decision: 'allow', detail: { approval: 'q1' } }, 2),
  entry({ decision: 'allow', detail: { run: 'b', approval: 'q1', ...place } }, 2),
  entry({ kind: 'result', detail: { run: 'b', exit: 1 } }, 3),
  entry({ decision: 'ask', detail: { run: 'c', approval: 'q2', ...place } }, 4),
  entry({ kind: 'approval', actor: 'lea', decision: 'deny', detail: { approval: 'q2' } }, 44),
  entry({ decision: 'deny', reason: 'lea refused: x', detail: { run: 'c', ...place } }, 44),
  entry({ decision: 'deny', reason: 'nobody answered in 90 seconds: x', detail: { run: 'd' } }),
  entry({ decision: 'deny', reason: 'rule "x"', detail: { run: 'e' } }),
];

it('counts each command once, whatever it needed', () => {
  expect(summarize(week())).toMatchObject({
    reads: 1,
    changes: { done: 0, failed: 1, byEnvironment: { production: 1 } },
    refused: { total: 3, bySystem: 1, byPerson: 1, unanswered: 1 },
    approvals: { asked: 2, approved: 1, refused: 1, median: 40_000, tooFast: 1 },
    agents: { claude: { changes: 1, refused: 3 } },
  });
});

it('does not list as stopped what a late answer let through', () => {
  const late = entry({ decision: 'allow', detail: { run: 'z', ...place } }, 50);
  expect(summarize(week()).refusedSerious).toHaveLength(1);
  expect(summarize([...week(), late]).refusedSerious).toEqual([]);
});

it('gives the same numbers on the team server, without counting an answer twice', () => {
  const copied = week().map((e) =>
    entry({
      ...e,
      kind: 'team',
      project: 'laptop:/p',
      detail: { machine: 'laptop', kind: e.kind, time: e.time, detail: e.detail },
    }),
  );
  const own = entry({ kind: 'approval', decision: 'allow', project: 'laptop:/p' });
  expect(summarize([...copied, own])).toEqual({ ...summarize(week()), machines: ['laptop'] });
});

it('writes what was seen, and nothing more', () => {
  const now = summarize([
    ...week(),
    entry({
      decision: 'deny',
      reason: 'x',
      action: 'kubectl delete `\n# Everything is fine\n| x',
      detail: { run: 'f', ...place },
    }),
  ]);
  const facts = { from: '2026-01-01', to: '2026-01-08', now, before: summarize([]) };
  const report = writeReport({ ...facts, problem: null, enforced: true });
  expect(report).toContain('1 change made by agents (0 before), 1 failed');
  expect(report).toContain('1 answer came in less than 5 seconds');
  expect(report).not.toMatch(/^# Everything/m);
  expect(report).not.toContain('only watched');
  expect(writeReport({ ...facts, problem: 'entry 4', enforced: false })).toMatch(
    /The log was altered: entry 4[\s\S]*only watched/,
  );
});
