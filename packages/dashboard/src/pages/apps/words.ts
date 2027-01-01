import type { AppsData, AppSummary, WatchedApp } from '../../api';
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

/** An update first, then a hidden company, then a named one. The rest has nothing to say. */
export function notable(list: WatchedApp[]): { told: WatchedApp[]; quiet: WatchedApp[] } {
  const weight = ({ update, named, problem }: WatchedApp): number =>
    (update ? 8 : 0) +
    (problem ? 1 : 0) +
    (named.some((n) => n.target) ? 4 : 0) +
    (named.length > 0 ? 2 : 0);
  return {
    told: list.filter((a) => weight(a) > 0).sort((a, b) => weight(b) - weight(a)),
    quiet: list.filter((a) => weight(a) === 0),
  };
}

/** One line for a company, with all its servers. A hidden one first. */
export function companies(named: WatchedApp['named']): WatchedApp['named'][] {
  const groups = new Map<string, WatchedApp['named']>();
  for (const one of [...named].sort((a, b) => Number(!a.target) - Number(!b.target))) {
    const key = `${one.company} ${one.purpose}`;
    groups.set(key, [...(groups.get(key) ?? []), one]);
  }
  return [...groups.values()];
}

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
