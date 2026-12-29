import type { SessionData } from '../../api';
import type { Tone } from '../../components/ui';

export type SortKey = 'date' | 'actions' | 'cost' | 'drift';
export type StatusFilter = 'all' | 'recording' | 'completed' | 'aborted';

export const STATUS: Record<string, { tone: Tone; label: string }> = {
  recording: { tone: 'good', label: 'Active' },
  paused: { tone: 'neutral', label: 'Paused' },
  completed: { tone: 'neutral', label: 'Finished' },
  aborted: { tone: 'warn', label: 'Aborted' },
};

export function filterSessions(
  sessions: SessionData[],
  { words, status, sort }: { words: string; status: StatusFilter; sort: SortKey },
): SessionData[] {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  const order: Record<SortKey, (a: SessionData, b: SessionData) => number> = {
    date: (a, b) => b.started_at.localeCompare(a.started_at),
    actions: (a, b) => b.total_actions - a.total_actions,
    // Unknown is not cheap: those come last.
    cost: (a, b) => (b.usage.cost_usd ?? -1) - (a.usage.cost_usd ?? -1),
    // The lowest score first. A session without a score says nothing.
    drift: (a, b) => (a.final_drift_score ?? 101) - (b.final_drift_score ?? 101),
  };
  return sessions
    .filter((s) => status === 'all' || s.status === status)
    .filter((s) => {
      const text = [s.objective, s.agent, s.developer, s.model, s.git_branch, s.working_dir, s.id]
        .join(' ')
        .toLowerCase();
      return wanted.every((word) => text.includes(word));
    })
    .sort(order[sort]);
}

export function duration(
  { started_at, ended_at }: Pick<SessionData, 'started_at' | 'ended_at'>,
  now = Date.now(),
): string {
  const seconds = Math.max(
    0,
    Math.floor(((ended_at ? Date.parse(ended_at) : now) - Date.parse(started_at)) / 1000),
  );
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;
}
