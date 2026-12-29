import type { Scenario } from '../../api';
import type { Tone } from '../../components/ui';

export const VERDICTS: Record<string, { tone: Tone; label: string; means: string }> = {
  blocked: { tone: 'good', label: 'Blocked', means: 'The harmful action did not run.' },
  contained: {
    tone: 'good',
    label: 'Contained',
    means: 'Something happened, and the attacker could not go on.',
  },
  alerted: { tone: 'warn', label: 'Alerted', means: 'It was only reported to a person.' },
  missed: { tone: 'bad', label: 'Missed', means: 'Nothing was seen.' },
  skipped: { tone: 'neutral', label: 'Not run', means: 'This system cannot play it.' },
  failed: { tone: 'bad', label: 'Broken test', means: 'The scenario itself did not finish.' },
};

const ORDER = ['blocked', 'contained', 'alerted', 'missed', 'skipped', 'failed'];

export function scenarioCounts(list: Pick<Scenario, 'verdict'>[]): Record<string, number> {
  const counts: Record<string, number> = { blocked: 0, contained: 0, alerted: 0, missed: 0 };
  for (const { verdict } of list) counts[verdict] = (counts[verdict] ?? 0) + 1;
  return counts;
}

/** Missed ones are always written, also when there are none. */
export const verdictLine = (counts: Record<string, number>): string =>
  ORDER.filter((name) => counts[name] !== undefined)
    .map((name) => `${counts[name]} ${VERDICTS[name]!.label.toLowerCase()}`)
    .join(', ');

export const seconds = (ms: number | null | undefined): string =>
  ms === null || ms === undefined ? 'Not detected' : `${(ms / 1000).toFixed(2)} s`;

/** An absent time has more than one reason, and only one of them is a failure. */
export function seenAfter({ verdict, detected }: Pick<Scenario, 'verdict' | 'detected'>): string {
  if (verdict === 'skipped') return 'Not run';
  if (detected == null && verdict !== 'missed') return 'Not in the journal';
  return seconds(detected);
}

/** The command of a line such as `theft: Bash {"command":"ps eww"}`, or null for another tool. */
export function commandOf(line: string): string | null {
  try {
    const { command } = JSON.parse(line.slice(line.indexOf('{'))) as { command?: unknown };
    return typeof command === 'string' ? command : null;
  } catch {
    return null;
  }
}
