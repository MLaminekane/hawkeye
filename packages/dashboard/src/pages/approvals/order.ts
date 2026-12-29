import type { ClosedApproval, Waiting } from '../../api';
import type { Tone } from '../../components/ui';

export type Order = 'urgent' | 'risk' | 'new';

/** A command that still waits comes first: later, the answer changes nothing for it. */
export function sortRequests(list: Waiting[], order: Order, now = Date.now()): Waiting[] {
  const ends = ({ waitsUntil }: Waiting): number => {
    const time = Date.parse(waitsUntil ?? '');
    return time > now ? time : Number.MAX_SAFE_INTEGER;
  };
  const by: Record<Order, (a: Waiting, b: Waiting) => number> = {
    urgent: (a, b) => ends(a) - ends(b) || b.score - a.score,
    risk: (a, b) => b.score - a.score || ends(a) - ends(b),
    new: (a, b) => b.created.localeCompare(a.created),
  };
  return [...list].sort(by[order]);
}

/** How a request ended. "Used" only means that the action ran after a yes. */
export function ending(item: Pick<ClosedApproval, 'status' | 'scope' | 'decidedBy'>): {
  tone: Tone;
  label: string;
} {
  if (item.status === 'pending') return { tone: 'neutral', label: 'No answer' };
  if (item.status === 'refused')
    return { tone: 'bad', label: item.decidedBy ? 'Refused' : 'Withdrawn' };
  if (item.scope === 'always') return { tone: 'warn', label: 'Always allowed' };
  if (item.scope === 'session') return { tone: 'good', label: 'Allowed: session' };
  return { tone: 'good', label: item.status === 'used' ? 'Allowed, used' : 'Allowed once' };
}
