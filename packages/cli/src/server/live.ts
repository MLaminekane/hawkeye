/** Tells open pages what happened. Reads only new rows, and nothing when no page is open. */

import type { Storage } from '@mklamine/hawkeye-core';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';

const INACTIVITY = 30 * 60_000;

export function watchActivity({
  storage,
  store,
  broadcast,
  watched,
}: {
  storage: Storage;
  store: GuardStore;
  project: string;
  broadcast: (message: Record<string, unknown>) => void;
  watched: () => boolean;
}): () => void {
  let lastEvent = storage.lastEventRow();
  let lastAudit = store.entries({ limit: 1 })[0]?.seq ?? 0;
  let active = false;

  const poll = setInterval(() => {
    try {
      if (!watched()) {
        active = false;
        return;
      }
      if (!active) {
        // The page just loaded everything: only what follows is new.
        active = true;
        lastEvent = storage.lastEventRow();
        lastAudit = store.entries({ limit: 1 })[0]?.seq ?? 0;
        return;
      }
      for (const { row, ...event } of storage.eventsAfter(lastEvent, 200)) {
        lastEvent = row;
        broadcast({ type: 'event', sessionId: event.session_id, event });
        if (event.drift_score !== null)
          broadcast({
            type: 'drift_update',
            sessionId: event.session_id,
            score: event.drift_score,
            flag: event.drift_flag,
          });
      }
      const [latest] = store.entries({ limit: 1 });
      if (latest && latest.seq !== lastAudit) {
        lastAudit = latest.seq;
        broadcast({ type: 'guard' });
      }
    } catch (error) {
      process.stderr.write(`hawkeye serve: ${String(error)}\n`);
    }
  }, 1000);

  // Agents do not always say when they leave.
  const close = setInterval(() => {
    for (const id of storage.closeInactive(new Date(Date.now() - INACTIVITY)))
      broadcast({ type: 'session_end', session: { id, status: 'completed' } });
  }, 60_000);

  return () => {
    clearInterval(poll);
    clearInterval(close);
  };
}
