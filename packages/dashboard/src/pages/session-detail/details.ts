/** What a line of the recording can show once open, and what the recording does not hold. */

import type { EventData } from '../../api';
import { toolName } from '../../protection';
import { costText, NOT_MEASURED, tokensText } from '../sessions/measures';
import { formatBytes } from './utils';

export interface Details {
  facts: [name: string, value: string | null][];
  /** Text as it was recorded. */
  text: { title: string; body: string } | null;
  /** What a person may look for here, and why it is not there. */
  missing: string | null;
}

export type Parsed = Record<string, unknown>;

export function read(event: Pick<EventData, 'data'>): Parsed {
  try {
    const data = JSON.parse(event.data) as unknown;
    return typeof data === 'object' && data !== null ? (data as Parsed) : {};
  } catch {
    return {};
  }
}

const string = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;
const number = (value: unknown): number | null => (typeof value === 'number' ? value : null);

function took(ms: number): string {
  if (!(ms > 0)) return NOT_MEASURED;
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

const lines = (data: Parsed): string | null =>
  number(data.linesAdded) === null && number(data.linesRemoved) === null
    ? null
    : `${number(data.linesAdded) ?? 0} added, ${number(data.linesRemoved) ?? 0} removed`;

const size = (data: Parsed): string | null => {
  const bytes = number(data.sizeAfter) ?? number(data.sizeBytes);
  return bytes ? formatBytes(bytes) : null;
};

/** `null` when opening the line would show nothing more: it then has no arrow. */
export function detailsOf(event: EventData, data: Parsed = read(event)): Details | null {
  const details = describe(event, data);
  const facts = details.facts.filter(([, value]) => value !== null);
  return facts.length > 0 || details.text ? { ...details, facts } : null;
}

function describe(event: EventData, data: Parsed): Details {
  const { type } = event;
  if (type === 'command') {
    const output = [string(data.stdout), string(data.stderr)].filter(Boolean).join('\n');
    return {
      facts: [
        ['Folder', string(data.cwd)],
        ['Exit code', number(data.exitCode)?.toString() ?? 'Not recorded'],
        ['Took', took(event.duration_ms)],
      ],
      text: output ? { title: 'Output', body: output } : null,
      missing: output
        ? null
        : 'No output in the recording: the command wrote nothing, or the agent did not pass it on.',
    };
  }
  if (type === 'llm_call') return model(event, data);
  if (type === 'api_call') {
    const input = data.input && typeof data.input === 'object' ? data.input : null;
    const empty = !input || Object.keys(input).length === 0;
    return {
      facts: [
        ['Tool', toolName(string(data.tool)) || null],
        ['Address', string(data.url)],
        ['Answer', number(data.statusCode)?.toString() ?? null],
        ['Took', event.duration_ms > 0 ? took(event.duration_ms) : null],
      ],
      text: empty ? null : { title: 'What it was given', body: JSON.stringify(input, null, 2) },
      missing: 'The result of the tool is checked for injections, then not kept.',
    };
  }
  if (type.startsWith('git_'))
    return {
      facts: [
        ['Command', string(data.command)],
        ['Commit', string(data.commitHash)],
        ['Message', string(data.message)],
        ['Branch', string(data.branch) ?? string(data.targetBranch)],
        ['Files', number(data.filesChanged)?.toString() ?? null],
        ['Lines', type === 'git_commit' ? lines(data) : null],
      ],
      text: null,
      missing: 'Of the output of Git, only these facts are kept.',
    };
  if (type.startsWith('file_'))
    return {
      facts: [
        ['File', string(data.path)],
        ['Before', string(data.oldPath)],
        ['Looked for', string(data.pattern)],
        ['Lines', type === 'file_write' ? lines(data) : null],
        ['Size', size(data)],
      ],
      text: null,
      missing:
        type === 'file_read'
          ? 'What the agent read is not kept.'
          : type === 'file_write'
            ? 'The text before and after was not recorded.'
            : null,
    };
  const body = string(data.stderr) ?? string(data.reasoning) ?? string(data.suggestion);
  return { facts: [], text: body ? { title: 'Recorded', body } : null, missing: null };
}

function model(event: EventData, data: Parsed): Details {
  const cached = number(data.cacheReadTokens);
  const said = [
    string(data.prompt) && `Question:\n${string(data.prompt)}`,
    string(data.response) && `Answer:\n${string(data.response)}`,
  ].filter((part) => typeof part === 'string');
  return {
    facts: [
      ['Model', string(data.model)],
      ['Read', number(data.promptTokens) === null ? null : tokens(data.promptTokens)],
      ['From the cache', cached ? tokens(cached) : null],
      ['Put in the cache', number(data.cacheCreateTokens) ? tokens(data.cacheCreateTokens) : null],
      ['Written', number(data.completionTokens) === null ? null : tokens(data.completionTokens)],
      ['Cost', event.cost_usd > 0 ? `${costText(event.cost_usd)}, estimated` : NOT_MEASURED],
      [
        'Left out',
        data.leftOut === true
          ? `Not in the totals: so many tokens at once come from before this recording${
              number(data.leftOutCost) ? ` (${costText(number(data.leftOutCost))})` : ''
            }`
          : null,
      ],
    ],
    text: said.length > 0 ? { title: 'Text', body: said.join('\n\n') } : null,
    missing:
      said.length > 0
        ? null
        : 'The question and the answer are not recorded: Hawkeye only reads how much the model used, once for each tool call.',
  };
}

const tokens = (value: unknown): string => `${tokensText(Number(value))} tokens`;

/** A count that the totals leave out. */
export const isLeftOut = (event: EventData): boolean =>
  event.type === 'llm_call' && read(event).leftOut === true;
