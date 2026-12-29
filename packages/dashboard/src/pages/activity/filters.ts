import type { ActivityQuery } from '../../api';

export const SHOW: Record<string, { label: string; query: ActivityQuery }> = {
  held: { label: 'Blocked and asked', query: { decision: 'deny,ask' } },
  allow: { label: 'Allowed', query: { kind: 'decision,team', decision: 'allow' } },
  network: { label: 'Network', query: { tool: 'network' } },
  injection: { label: 'Injections', query: { kind: 'injection' } },
  people: { label: 'People', query: { kind: 'approval,stop,resume,policy,access' } },
  all: { label: 'Everything', query: {} },
};

const KEYS = ['q', 'agent', 'tool', 'session', 'risk', 'rule'] as const;

/** The address of the page is the filter: a link shows the same thing to somebody else. */
export function readFilter(params: URLSearchParams): { show: string; query: ActivityQuery } {
  const linked = params.has('session') || params.has('rule') || params.has('q');
  const wanted = params.get('show') ?? '';
  const show = wanted in SHOW ? wanted : linked ? 'all' : 'held';
  const query: ActivityQuery = {};
  for (const key of KEYS) {
    const value = params.get(key);
    if (value) query[key] = value;
  }
  // The choice of the person about the tool is narrower than the tab.
  return { show, query: { ...SHOW[show]!.query, ...query } };
}
