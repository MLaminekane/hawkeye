import type { SessionRow } from '@mklamine/hawkeye-core';
import { expect, it } from 'vitest';
import { workingSession } from './working.js';

const tracked = {
  hawkeyeSessionId: 'recorded',
  objective: 'Claude Code Session',
  startedAt: '2026-12-28T10:00:00.000Z',
  lastActivityAt: '2026-12-28T11:00:00.000Z',
  // What the hook counts for itself. The page must not show it.
  totalCostUsd: 101.56,
  driftScores: [70, 85],
};

it('gives a working session the numbers of its recording, not the running counters', () => {
  const row = {
    objective: 'Fix the login',
    agent: 'claude-code',
    git_branch: 'main',
    counts: { events: 538, actions: 341 },
    usage: { cost_usd: 24.34 },
    final_drift_score: 78,
  } as SessionRow;
  expect(workingSession('agent', tracked, row)).toMatchObject({
    objective: 'Fix the login',
    branch: 'main',
    actions: 341,
    costUsd: 24.34,
    drift: 78,
  });
});

it('says nothing about a session without a recording', () => {
  expect(workingSession('agent', tracked, null)).toMatchObject({
    objective: 'Claude Code Session',
    actions: null,
    costUsd: null,
    drift: null,
  });
});
