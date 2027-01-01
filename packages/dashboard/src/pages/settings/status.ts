/** Real state of what is set up outside of this page. No React here. */

import type { SystemData } from '../../api';
import type { Tone } from '../../components/ui';

export interface State {
  tone: Tone;
  label: string;
}

export function alertState(tested: SystemData['alerts'][number]['tested']): State {
  if (!tested) return { tone: 'neutral', label: 'Never tested' };
  return tested.problem ? { tone: 'bad', label: 'Failed' } : { tone: 'good', label: 'Worked' };
}

/** Not running is neutral: the protection does not use a model. */
export function localState(
  provider: 'ollama' | 'lmstudio',
  model: string,
  found: { available: boolean; models: string[] } | undefined,
): State & { why: string; command?: string } {
  const name = provider === 'ollama' ? 'Ollama' : 'LM Studio';
  const start = provider === 'ollama' ? 'ollama serve' : 'lms server start';
  if (!found) return { tone: 'neutral', label: 'Looking', why: `Asking ${name}.` };
  if (!found.available)
    return {
      tone: 'neutral',
      label: 'Not running',
      why: `Nothing is less protected. ${name} is only needed for explanations and for the drift of hawkeye record.`,
      command: start,
    };
  const has = found.models.some((m) => m === model || m.replace(/:latest$/, '') === model);
  if (!has)
    return {
      tone: 'warn',
      label: 'Model missing',
      why: `${name} runs, but does not have ${model}.`,
      ...(provider === 'ollama' && /^[\w.:/-]+$/.test(model)
        ? { command: `ollama pull ${model}` }
        : {}),
    };
  return { tone: 'good', label: 'Running', why: `${name} answers, with ${model}.` };
}

export const PARTS = [
  { value: 'protection', label: 'Protection' },
  { value: 'approvals', label: 'Approvals' },
  { value: 'people', label: 'People' },
  { value: 'keys', label: 'API keys' },
  { value: 'tools', label: 'Tools and monitor' },
  { value: 'notifications', label: 'Notifications' },
  { value: 'model', label: 'Local model' },
  { value: 'team', label: 'Team' },
  { value: 'data', label: 'Data' },
  { value: 'terminal', label: 'Terminal' },
] as const;
export type Part = (typeof PARTS)[number]['value'];

export const readPart = (value: string | null): Part =>
  PARTS.find((part) => part.value === value)?.value ?? 'protection';

export const bytes = (value: number | null): string =>
  value === null
    ? 'Not created yet'
    : value >= 1_048_576
      ? `${(value / 1_048_576).toFixed(1)} MB`
      : `${Math.ceil(value / 1024)} KB`;
