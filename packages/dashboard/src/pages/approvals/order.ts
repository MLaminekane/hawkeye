import type { ClosedApproval, Waiting } from '../../api';
import type { Tone } from '../../components/ui';

export type Order = 'risk' | 'new';

export function sortRequests(list: Waiting[], order: Order): Waiting[] {
  const by: Record<Order, (a: Waiting, b: Waiting) => number> = {
    risk: (a, b) => b.score - a.score || b.created.localeCompare(a.created),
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
