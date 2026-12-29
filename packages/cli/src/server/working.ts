/** One agent that works now, with the numbers every other page shows about its session. */

import type { SessionRow } from '@mklamine/hawkeye-core';
import type { HookSession } from '../hook/sessions.js';

type Tracked = Pick<HookSession, 'hawkeyeSessionId' | 'objective' | 'startedAt' | 'lastActivityAt'>;

/**
 * Cost, score and actions come from the recording. The hook also keeps running counters, but they
 * only help it to work: nothing corrects those that an older version wrote.
 */
export function workingSession(id: string, tracked: Tracked, row: SessionRow | null) {
  return {
    id,
    hawkeyeId: tracked.hawkeyeSessionId,
    objective: row?.objective ?? tracked.objective,
    agent: row?.agent ?? null,
    branch: row?.git_branch ?? null,
    startedAt: tracked.startedAt,
    lastActivityAt: tracked.lastActivityAt,
    actions: row?.counts.actions ?? null,
    costUsd: row?.usage.cost_usd ?? null,
    drift: row?.final_drift_score ?? null,
  };
}
