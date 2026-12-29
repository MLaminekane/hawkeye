/** Words for numbers that may not exist. An unknown value is never written as zero. */

import type { GlobalStatsData, SessionData } from '../../api';
import { count } from '../../protection';

export const NOT_MEASURED = 'Not measured';

export const costText = (usd: number | null): string =>
  usd === null ? NOT_MEASURED : `$${usd.toFixed(usd > 0 && usd < 0.1 ? 4 : 2)}`;

export const tokensText = (tokens: number | null): string =>
  tokens === null ? NOT_MEASURED : Math.round(tokens).toLocaleString('en-US');

export const scoreText = (score: number | null): string =>
  score === null ? NOT_MEASURED : `${Math.round(score)}/100`;

/** One session among others with the same name. */
export const shortId = (id: string): string => id.slice(0, 8);

/** What was recorded, in words: a list of actions is shorter than the list of everything. */
export function recorded({ counts, usage }: Pick<SessionData, 'counts' | 'usage'>): string {
  const answers = usage.responses + usage.left_out;
  const notes = Math.max(0, counts.events - counts.actions - answers - counts.errors);
  const parts = [
    count(counts.actions, 'action'),
    answers > 0 && count(answers, 'count of model usage', 'counts of model usage'),
    counts.errors > 0 && count(counts.errors, 'error'),
    notes > 0 && count(notes, 'note'),
  ].filter((part) => part !== false);
  const last = parts.pop()!;
  return `${count(counts.events, 'step')} recorded: ${parts.length > 0 ? `${parts.join(', ')} and ` : ''}${last}.`;
}

/** Where the usage of a session comes from, and what was left out of it. */
export function usageSource({ usage, model }: Pick<SessionData, 'usage' | 'model'>): string {
  if (usage.responses === 0)
    return usage.cost_usd === null
      ? 'The agent wrote no usage that Hawkeye could read, so its cost is unknown.'
      : 'An older version wrote this cost without the tokens behind it: it cannot be checked.';
  const parts = [
    `Estimate at the public price of ${model ?? 'its model'}, from ${count(usage.responses, 'count')} in the transcript of the agent. Not a bill.`,
  ];
  if (usage.cached_tokens > 0)
    parts.push(
      `${Math.round(usage.cached_tokens).toLocaleString('en-US')} of the tokens were read again from the cache.`,
    );
  if (usage.counted_twice)
    parts.push('An older version wrote the same cost twice: it is counted once.');
  if (usage.guessed_models.length > 0)
    parts.push(
      `${usage.guessed_models.join(', ')} has no known price: it was counted at the price of another model.`,
    );
  if (usage.left_out > 0)
    parts.push(
      `${usage.left_out} ${usage.left_out === 1 ? 'count' : 'counts'} from before this recording left out.`,
    );
  return parts.join(' ');
}

/** What the totals are about: rarely every session. */
export function totalsSource(stats: GlobalStatsData): string {
  const { total_sessions: all, measured_sessions: read, scored_sessions: scored } = stats;
  if (all === 0) return 'No session yet.';
  return [
    read === 0
      ? 'No agent wrote its usage: the total cost is unknown.'
      : `Cost and tokens are about ${read} of ${all} sessions, those whose agent wrote its usage. Estimates at public prices, not a bill.`,
    scored === 0
      ? 'No session was scored for drift.'
      : `The score is the average of ${scored} of ${all} sessions.`,
    stats.corrected_sessions > 0
      ? `Older versions counted too much in ${stats.corrected_sessions} sessions: corrected here.`
      : '',
    stats.copied_sessions > 0
      ? `${count(stats.copied_sessions, 'copy', 'copies')} made by a fork not counted again.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
}
