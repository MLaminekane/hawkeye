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
  tool: 'Bash',
  action: 'git push --force',
  decision: null,
  score: null,
  reason: null,
  signals: [],
  detail: null,
  ...more,
});
const risk = (title: string, score: number) => ({
  id: 'x' as never,
  category: 'x' as never,
  title,
  score,
  refs: [],
  evidence: '',
});
const deny = (approval: string, second: number, more: Partial<AuditEntry> = {}): AuditEntry =>
  entry(
    {
      decision: 'deny',
      detail: { approval },
      signals: [risk('Small', 0.3), risk('Rewrites history', 0.9)],
      ...more,
    },
    second,
  );
const answer = (approval: string, decision: 'allow' | 'deny', second: number): AuditEntry =>
  entry({ kind: 'approval', actor: 'lea', decision, detail: { approval } }, second);

const week = (): AuditEntry[] => [
  entry({ decision: 'allow' }),
  entry({ decision: 'ask' }),
  deny('q1', 0),
  // The agent tried again: the same request, still waiting since the first time.
  deny('q1', 1),
  answer('q1', 'deny', 40),
  deny('q2', 41, { action: 'rm -rf /' }),
  entry({ decision: 'deny', action: 'touch a', reason: 'Every change is frozen' }, 50),
  entry({ kind: 'stop', actor: 'lea' }, 51),
];

it('counts what is in the log', () => {
  expect(summarize(week())).toMatchObject({
    refused: {
      total: 4,
      byRisk: { 'Rewrites history': 3, 'Stopped or frozen by a person': 1 },
    },
    asked: 1,
    answers: { approved: 0, refused: 1, median: 40_000, tooFast: 0 },
    stops: 1,
    agents: { claude: { refused: 4, asked: 1 } },
  });
});

it('does not list as refused what a person let through later', () => {
  expect(summarize(week()).stillRefused).toHaveLength(4);
  const later = summarize([...week(), deny('q3', 52), answer('q3', 'allow', 54)]);
  expect(later.stillRefused.map((r) => r.action)).toEqual(['rm -rf /', 'touch a']);
  expect(later.answers.tooFast).toBe(1);
});

it('writes what was seen, and nothing more', () => {
  const now = summarize([
    ...week(),
    deny('q4', 55, { action: 'rm `\n# Everything is fine\n| x' }),
    deny('q5', 56),
    answer('q5', 'deny', 57),
  ]);
  const facts = { from: '2026-01-01', to: '2026-01-08', now, before: summarize([]) };
  const report = writeReport({ ...facts, problem: null });
  expect(report).toContain('6 actions refused (0 before)');
  expect(report).toContain('1 answer came in less than 5 seconds');
  expect(report).not.toMatch(/^# Everything/m);
  expect(writeReport({ ...facts, problem: 'entry 4' })).toContain('The log was altered: entry 4');
});
