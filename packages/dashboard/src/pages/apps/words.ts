import type { AppsData, AppSummary } from '../../api';
import type { Tone } from '../../components/ui';

export type App = AppsData['apps'][number];

export const appName = (path: string): string =>
  path
    .split('/')
    .pop()!
    .replace(/\.app$/, '');

export const size = (bytes: number): string =>
  bytes >= 1_048_576
    ? `${(bytes / 1_048_576).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** What a person should look at first. There is no score: a number would hide the reason. */
export function appState({ report, changes, reference }: App): { tone: Tone; label: string } {
  if (!report) return { tone: 'neutral', label: 'Not read yet' };
  if (!report.signature.valid) return { tone: 'bad', label: 'Bad signature' };
  if (changes.some((c) => c.level === 'high')) return { tone: 'bad', label: 'Changed: look' };
  if (report.opaque.length > 0) return { tone: 'bad', label: 'Unreadable module' };
  if (changes.length > 0) return { tone: 'warn', label: 'Changed' };
  if (!reference) return { tone: 'neutral', label: 'Read, not accepted' };
  return { tone: 'good', label: 'As accepted' };
}

export function signatureLine({
  valid,
  authority,
  team,
  hardened,
  notarized,
}: AppSummary['signature']): string {
  if (!valid) return 'Not valid: the files are not those the author signed';
  return [
    authority ?? 'Valid',
    team && `team ${team}`,
    notarized === true ? 'checked by Apple' : notarized === false ? 'not checked by Apple' : null,
    hardened ? 'hardened' : 'not hardened',
  ]
    .filter(Boolean)
    .join(', ');
}

const LEVELS: Record<'high' | 'medium' | 'low', { tone: Tone; label: string }> = {
  high: { tone: 'bad', label: 'Important' },
  medium: { tone: 'warn', label: 'To look at' },
  low: { tone: 'neutral', label: 'Minor' },
};
export const changeLevel = (level: keyof typeof LEVELS): { tone: Tone; label: string } =>
  LEVELS[level];
