import type { SessionComparisonData } from '../../api';
import { costText } from '../sessions/measures';

export interface Metric {
  id: string;
  label: string;
  /** Where the number comes from, and its unit when the value does not say it. */
  source: string;
  /**
   * Which end is better. Most numbers are neither good nor bad: a session that waited for a person
   * is longer, and one that was blocked more often may only have had a harder task.
   */
  best?: 'low' | 'high';
  value: (run: SessionComparisonData) => number | null;
  text: (value: number) => string;
}

const whole = (value: number) => Math.round(value).toLocaleString('en-US');

export function time(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;
}

export const METRICS: Metric[] = [
  {
    id: 'cost',
    label: 'Cost, estimated',
    source: 'US dollars at public prices, from the transcript of the agent. Not a bill',
    best: 'low',
    value: (run) => run.session.usage.cost_usd,
    text: costText,
  },
  {
    id: 'duration',
    label: 'Duration',
    source: 'From the first event to the last, waiting included',
    value: (run) => run.durationMs,
    text: time,
  },
  {
    id: 'drift',
    label: 'On track',
    source: 'Drift score, by local rules',
    best: 'high',
    value: (run) => run.session.final_drift_score,
    text: (value) => `${Math.round(value)}/100`,
  },
  {
    id: 'blocked',
    label: 'Blocked actions',
    source: 'Recorded events',
    value: (run) => run.stats.guardrail_count,
    text: whole,
  },
  {
    id: 'errors',
    label: 'Errors',
    source: 'Recorded events',
    best: 'low',
    value: (run) => run.stats.error_count,
    text: whole,
  },
  {
    id: 'actions',
    label: 'Actions',
    source: 'Recorded events: commands, files, calls',
    value: (run) => run.session.total_actions,
    text: whole,
  },
  {
    id: 'commands',
    label: 'Commands',
    source: 'Recorded events',
    value: (run) => run.stats.command_count,
    text: whole,
  },
  {
    id: 'files',
    label: 'Files changed',
    source: 'Different files',
    value: (run) => run.filesChanged.length,
    text: whole,
  },
  {
    id: 'tokens',
    label: 'Tokens',
    source: 'From the transcript, cache included',
    value: (run) => run.session.usage.tokens,
    text: whole,
  },
  {
    id: 'cached',
    label: 'Of which from the cache',
    source: 'Read again at a much lower price',
    value: (run) => (run.session.usage.tokens === null ? null : run.session.usage.cached_tokens),
    text: whole,
  },
];

/** While one still runs, its numbers are not final and nobody wins. */
export const comparable = (runs: SessionComparisonData[]): boolean =>
  runs.every((run) => run.session.status !== 'recording');

/** Positions of the best value. Nobody wins alone, or when everyone is equal. */
export function winners(values: (number | null)[], best: Metric['best']): number[] {
  const known = values.filter((value) => value !== null);
  if (!best || known.length < 2 || new Set(known).size < 2) return [];
  const target = best === 'low' ? Math.min(...known) : Math.max(...known);
  return values.flatMap((value, index) => (value === target ? [index] : []));
}

/** The quote in front stops a spreadsheet from running an objective as a formula. */
function cell(value: string | number | null): string {
  if (typeof value === 'number') return String(value);
  const text = /^[=+\-@\t\r]/.test(value ?? '') ? `'${value}` : (value ?? '');
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(runs: SessionComparisonData[]): string {
  const header = ['session', 'objective', 'agent', 'model', 'status', 'started_at'];
  return [
    [...header, ...METRICS.map((metric) => metric.id)],
    ...runs.map((run) => [
      run.session.id,
      run.session.objective,
      run.session.agent,
      run.session.model,
      run.session.status,
      run.session.started_at,
      ...METRICS.map((metric) => metric.value(run)),
    ]),
  ]
    .map((row) => row.map(cell).join(','))
    .join('\n');
}
