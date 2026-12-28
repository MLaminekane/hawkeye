/** Applies a policy to what already happened, to see its effect before accepting it. */

import {
  classify,
  EFFECTS,
  govern,
  resolveTarget,
  type Classification,
  type Effect,
  type GovernorDecision,
  type GovernorPolicy,
} from '@mklamine/hawkeye-core/governor';
import type { AuditEntry, GuardStore } from '@mklamine/hawkeye-core/protection';

export interface Simulated {
  time: string;
  action: string;
  agent: string;
  environment: string;
  effect: Effect;
  before: GovernorDecision;
  after: GovernorDecision;
  source: string;
}

interface Detail {
  run?: string;
  effect?: Effect;
  facts?: Record<string, string>;
  resources?: string[];
}

/** One entry by command: an approval writes several entries with the same run number. */
export function governedRuns(store: GuardStore, since: string): AuditEntry[] {
  const seen = new Set<string>();
  const out: AuditEntry[] = [];
  let after = 0;
  for (;;) {
    const page = store.entries({ kind: 'decision', since, after, ascending: true, limit: 5000 });
    for (const entry of page) {
      after = entry.seq;
      const run = (entry.detail as Detail | null)?.run;
      if (!run || seen.has(run)) continue;
      seen.add(run);
      out.push(entry);
    }
    if (page.length < 5000) return out;
  }
}

export function simulate(
  entries: AuditEntry[],
  before: GovernorPolicy,
  after: GovernorPolicy,
): Simulated[] {
  return entries.map((entry) => {
    const detail = entry.detail as Detail;
    const effect = EFFECTS.includes(detail.effect as Effect) ? detail.effect! : 'unknown';
    const words = (entry.action ?? '').split(' ');
    const classification: Classification = {
      ...classify(entry.tool ?? '', words.slice(1)),
      // What was seen that day, with the files and the plan.
      effect,
      resources: detail.resources ?? [],
      reasons: [],
    };
    const judge = (policy: GovernorPolicy) => {
      const target = resolveTarget(policy, detail.facts ?? {}, classification.resources);
      return { target, ...govern(policy, { classification, target, agent: entry.agent ?? '' }) };
    };
    const next = judge(after);
    return {
      time: entry.time,
      action: entry.action ?? '',
      agent: entry.agent ?? '',
      environment: next.target.environment,
      effect,
      before: judge(before).decision,
      after: next.decision,
      source: next.source,
    };
  });
}
