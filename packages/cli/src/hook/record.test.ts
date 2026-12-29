import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Storage } from '@mklamine/hawkeye-core';
import { openTraces, recordToolCall } from './record.js';
import { openSession } from './sessions.js';

let project: string;
let storage: Storage;
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'hawkeye-record-'));
  storage = openTraces(project);
});
afterEach(() => {
  storage.close();
  rmSync(project, { recursive: true, force: true });
});

it('scores what the agent does now, not how the session began', () => {
  const session = openSession(project, 'agent-1', storage, 'codex', 'Fix the tests');
  const run = (failed: boolean) =>
    recordToolCall(
      project,
      storage,
      session,
      { tool: 'Bash', input: { command: 'pnpm test' } },
      failed ? 'exit code 1' : 'ok',
      {},
      { cwd: project, failed, agent: 'codex' },
    );
  const checks = (times: number, failed: boolean) =>
    Array.from({ length: times }, () => run(failed).drift).filter((drift) => drift !== null);

  const start = checks(10, true);
  expect(start.at(-1)?.flag).toBe('critical');
  // Twenty good actions later, nothing bad is left in what is scored.
  const later = checks(20, false);
  expect(later.at(-1)?.flag).toBe('ok');
  expect(later.at(-1)!.score).toBeGreaterThan(start.at(-1)!.score);
});
