import type { SessionComparisonData } from '../../api';

export interface Metric {
  id: string;
  label: string;
  /** Which end is better. Some numbers are neither good nor bad. */
  best?: 'low' | 'high';
  value: (run: SessionComparisonData) => number | null;
  text: (value: number) => string;
}

const whole = (value: number) => Math.round(value).toLocaleString('en-US');
const dollars = (value: number) => `$${value.toFixed(value > 0 && value < 0.1 ? 4 : 2)}`;

export function time(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;
}

export const METRICS: Metric[] = [
  {
    id: 'cost',
    label: 'Cost',
    best: 'low',
    value: (run) => run.session.total_cost_usd,
    text: dollars,
  },
  { id: 'duration', label: 'Duration', best: 'low', value: (run) => run.durationMs, text: time },
  {
    id: 'drift',
    label: 'On track',
    best: 'high',
    value: (run) => run.session.final_drift_score,
    text: (value) => `${Math.round(value)}/100`,
  },
  {
    id: 'blocked',
    label: 'Blocked actions',
    best: 'low',
    value: (run) => run.stats.guardrail_count,
    text: whole,
  },
  {
    id: 'errors',
    label: 'Errors',
    best: 'low',
    value: (run) => run.stats.error_count,
    text: whole,
  },
  { id: 'actions', label: 'Actions', value: (run) => run.session.total_actions, text: whole },
  { id: 'commands', label: 'Commands', value: (run) => run.stats.command_count, text: whole },
  { id: 'files', label: 'Files changed', value: (run) => run.filesChanged.length, text: whole },
  { id: 'tokens', label: 'Tokens', value: (run) => run.session.total_tokens, text: whole },
];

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
