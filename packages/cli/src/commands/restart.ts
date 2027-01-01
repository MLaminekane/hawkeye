import { Command } from 'commander';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import chalk from 'chalk';
import { DEFAULT_CLAUDE_MODEL, Storage } from '@mklamine/hawkeye-core';
import { getDeveloperName } from '../config.js';
import { withSessions } from '../hook/sessions.js';

export interface Restarted {
  id: string;
  objective: string;
  agent: string;
  model: string;
  ended: { id: string; objective: string }[];
}

/** Ends what is open and starts a session like the given one, or like the last. */
export function restartSession(
  storage: Storage,
  project: string,
  wanted: { from?: string; objective?: string; agent?: string; model?: string } = {},
): Restarted {
  let source: { objective: string; agent: string; model: string } | null = null;
  if (wanted.from) {
    const found = storage.getSession(wanted.from);
    if (!found.ok || !found.value) throw new Error(`Session not found: ${wanted.from}`);
    const { objective, metadata } = found.value;
    const meta = (typeof metadata === 'string' ? JSON.parse(metadata) : (metadata ?? {})) as {
      agent?: string;
      model?: string;
    };
    source = {
      objective,
      agent: meta.agent || 'claude-code',
      model: meta.model || DEFAULT_CLAUDE_MODEL,
    };
  }
  const active = (['recording', 'paused'] as const).flatMap((status) => {
    const list = storage.listSessions({ status });
    return list.ok ? list.value : [];
  });
  for (const { id } of active) storage.endSession(id, 'completed');

  const objective = wanted.objective || source?.objective || active[0]?.objective || 'New Session';
  const agent = wanted.agent || source?.agent || 'claude-code';
  const model = wanted.model || source?.model || DEFAULT_CLAUDE_MODEL;
  const id = randomUUID();
  storage.createSession({
    id,
    objective,
    startedAt: new Date(),
    status: 'recording',
    metadata: { agent, model, workingDir: project, developer: getDeveloperName() },
    totalCostUsd: 0,
    totalTokens: 0,
    totalActions: 0,
  });
  // The hook then records in this session.
  updateHookSessions(project, id, objective);
  return {
    id,
    objective,
    agent,
    model,
    ended: active.map((s) => ({ id: s.id, objective: s.objective })),
  };
}

export const restartCommand = new Command('restart')
  .description('Restart a session (re-open a completed session or end active ones and start fresh)')
  .argument('[session-id]', 'Session ID (or prefix) to restart')
  .option('-o, --objective <text>', 'Objective for the new session')
  .option('-a, --agent <name>', 'Agent name')
  .option('-m, --model <name>', 'Model name')
  .action(
    (from: string | undefined, options: { objective?: string; agent?: string; model?: string }) => {
      const cwd = process.cwd();
      const dbPath = join(cwd, '.hawkeye', 'traces.db');
      if (!existsSync(dbPath)) {
        console.error(chalk.red('No database found. Run `hawkeye init` first.'));
        process.exit(1);
      }
      const storage = new Storage(dbPath);
      try {
        const done = restartSession(storage, cwd, { ...options, ...(from ? { from } : {}) });
        for (const s of done.ended)
          console.log(chalk.dim(`  Ended: ${s.id.slice(0, 8)}… — ${s.objective.slice(0, 50)}`));
        console.log('');
        if (done.ended.length > 0)
          console.log(chalk.dim(`  ${done.ended.length} session(s) ended`));
        console.log(chalk.green(`  New session started: ${done.id.slice(0, 8)}…`));
        console.log(chalk.dim(`  Objective: ${done.objective}`));
        console.log(chalk.dim(`  Agent: ${done.agent}  Model: ${done.model}`));
        console.log('');
      } catch (error) {
        console.error(chalk.red((error as Error).message));
        process.exitCode = 1;
      } finally {
        storage.close();
      }
    },
  );

/** The most recent agent continues in the new session. The others open their own. */
function updateHookSessions(cwd: string, sessionId: string, objective: string): void {
  withSessions(cwd, (sessions) => {
    const last = Object.entries(sessions)
      .sort(([, a], [, b]) => a.lastActivityAt.localeCompare(b.lastActivityAt))
      .at(-1);
    for (const key of Object.keys(sessions)) delete sessions[key];
    if (!last) return;
    const now = new Date().toISOString();
    sessions[last[0]] = {
      ...last[1],
      hawkeyeSessionId: sessionId,
      objective,
      startedAt: now,
      lastActivityAt: now,
      eventCount: 0,
      totalCostUsd: 0,
      driftScores: [],
    };
  });
}
