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
    source: 'From the start of the recording to its end, waiting included',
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
    value: (run) => run.session.counts.blocked,
    text: whole,
  },
  {
    id: 'errors',
    label: 'Errors',
    source: 'Recorded events',
    best: 'low',
    value: (run) => run.session.counts.errors,
    text: whole,
  },
  {
    id: 'actions',
    label: 'Actions',
    source: 'What the agent did or tried. Usage, errors and notes are not actions',
    value: (run) => run.session.counts.actions,
    text: whole,
  },
  {
    id: 'commands',
    label: 'Commands',
    source: 'Recorded events',
    value: (run) => run.session.counts.commands,
    text: whole,
  },
  {
    id: 'files',
    label: 'Files changed',
    source: 'Different files, whatever the number of writes',
    value: (run) => run.session.counts.files,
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

export interface Condition {
  id: string;
  label: string;
  /** `unknown` when nothing in the recordings can tell. It is never taken for a yes. */
  state: 'yes' | 'no' | 'unknown';
  detail: string;
  /** Without it, no value can be called the best. The others are only worth knowing. */
  needed: boolean;
}

/** Names given by Hawkeye when the agent did not say what it was asked. */
const NO_TASK = /^((claude code|codex) session|untitled)?$/i;

/** What two recordings must share before their numbers say something about the agents. */
export function conditions(runs: SessionComparisonData[]): Condition[] {
  const sessions = runs.map((run) => run.session);
  const different = <T>(value: (session: (typeof sessions)[number]) => T): T[] => [
    ...new Set(sessions.map(value)),
  ];
  const running = sessions.filter((s) => s.status === 'recording' || s.status === 'paused').length;
  const tasks = different((s) => s.objective.trim().toLowerCase().replace(/\s+/g, ' '));
  const unnamed = tasks.some((task) => NO_TASK.test(task));
  const folders = different((s) => s.working_dir);
  const branches = different((s) => s.git_branch);
  const commits = different((s) => s.git_commit_before);
  const origins = sessions.map((s) => s.forked_from ?? s.id);
  const copies = new Set(origins).size < origins.length;
  const unread = sessions.filter((s) => s.usage.cost_usd === null).length;
  const corrected = sessions.filter(
    (s) => s.usage.left_out > 0 || s.usage.guessed_models.length > 0,
  ).length;
  return [
    {
      id: 'finished',
      label: 'All finished',
      state: running === 0 ? 'yes' : 'no',
      detail: running === 0 ? 'The numbers are final.' : `${running} not finished yet.`,
      needed: true,
    },
    {
      id: 'task',
      label: 'Same task',
      state: tasks.length > 1 ? 'no' : unnamed ? 'unknown' : 'yes',
      detail:
        tasks.length > 1
          ? 'The objectives are different.'
          : unnamed
            ? 'The agent did not say what it was asked: the name is the one Hawkeye gives.'
            : 'The objectives are written the same way. Hawkeye does not compare the results.',
      needed: true,
    },
    {
      id: 'project',
      label: 'Same project',
      state: folders.length === 1 ? 'yes' : 'no',
      detail: folders.length === 1 ? folders[0]! : `${folders.length} different folders.`,
      needed: true,
    },
    {
      id: 'separate',
      label: 'Separate recordings',
      state: copies ? 'no' : 'yes',
      detail: copies ? 'One is a copy of another, made by a fork.' : 'None is a copy of another.',
      needed: true,
    },
    {
      id: 'start',
      label: 'Same starting point',
      state: commits.length > 1 || branches.length > 1 ? 'no' : commits[0] ? 'yes' : 'unknown',
      detail:
        branches.length > 1
          ? `Branches ${branches.map((b) => b ?? 'not known').join(' and ')}.`
          : commits.length > 1
            ? 'They began on different commits.'
            : commits[0]
              ? `Commit ${commits[0].slice(0, 7)}.`
              : `${branches[0] ? `Branch ${branches[0]}, but the` : 'The'} commit at the start was not recorded.`,
      needed: false,
    },
    {
      id: 'cost',
      label: 'Cost read the same way',
      state: unread > 0 ? 'unknown' : corrected > 0 ? 'no' : 'yes',
      detail:
        unread > 0
          ? `Not measured in ${unread} of ${sessions.length}.`
          : corrected > 0
            ? `Corrected or priced like another model in ${corrected}: see “About the cost”.`
            : 'All from the transcript of the agent, at public prices.',
      needed: false,
    },
  ];
}

/** Only then does a page say which value is the best. */
export const comparable = (runs: SessionComparisonData[]): boolean =>
  conditions(runs).every(({ needed, state }) => !needed || state === 'yes');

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
  const header = ['session', 'objective', 'agent', 'model', 'branch', 'status', 'started_at'];
  return [
    [...header, ...METRICS.map((metric) => metric.id)],
    ...runs.map((run) => [
      run.session.id,
      run.session.objective,
      run.session.agent,
      run.session.model,
      run.session.git_branch,
      run.session.status,
      run.session.started_at,
      ...METRICS.map((metric) => metric.value(run)),
    ]),
  ]
    .map((row) => row.map(cell).join(','))
    .join('\n');
}
