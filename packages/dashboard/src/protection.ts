/** Turns the state of the protection into words. No React here. */

import type { AuditEntry, Cover, Level, PostureItem } from './api';
import type { Tone } from './components/ui';

/** How a level looks. The word is always written: the colour only helps. */
export const LEVELS: Record<Level, { tone: Tone; label: string }> = {
  protected: { tone: 'good', label: 'Protected' },
  partial: { tone: 'warn', label: 'Partly protected' },
  frozen: { tone: 'warn', label: 'Frozen' },
  degraded: { tone: 'bad', label: 'Degraded' },
};

export const POSTURE: Record<PostureItem['state'], { tone: Tone; label: string }> = {
  on: { tone: 'good', label: 'On' },
  partial: { tone: 'warn', label: 'Partly' },
  off: { tone: 'neutral', label: 'Off' },
  problem: { tone: 'bad', label: 'Problem' },
};

export const COVER: Record<Cover, { tone: Tone; label: string }> = {
  held: { tone: 'good', label: 'Stops' },
  none: { tone: 'neutral', label: 'Not covered' },
};

/** Same limits as the engine: from 0.50 a person decides, from 0.85 it is blocked. */
export function risk(score: number | null): { tone: Tone; label: string } {
  if (score === null) return { tone: 'neutral', label: 'Risk not measured' };
  const value = score.toFixed(2);
  if (score >= 0.85) return { tone: 'bad', label: `High risk ${value}` };
  if (score >= 0.5) return { tone: 'warn', label: `Medium risk ${value}` };
  return { tone: 'neutral', label: score > 0 ? `Low risk ${value}` : 'No risk found' };
}

/** `1:05`, or null when the time is over. */
export function left(until: string | null, now: number): string | null {
  const seconds = until ? Math.ceil((Date.parse(until) - now) / 1000) : 0;
  if (seconds <= 0) return null;
  const minutes = Math.floor(seconds / 60);
  return minutes >= 60
    ? `${Math.floor(minutes / 60)} h ${minutes % 60} min`
    : `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

const OUTCOMES: Record<string, { tone: Tone; label: string }> = {
  deny: { tone: 'bad', label: 'Blocked' },
  ask: { tone: 'warn', label: 'Asked' },
  allow: { tone: 'good', label: 'Allowed' },
  injection: { tone: 'warn', label: 'Alerted: injection' },
  approval: { tone: 'neutral', label: 'Approval' },
  stop: { tone: 'bad', label: 'Stop' },
  resume: { tone: 'neutral', label: 'Resume' },
  policy: { tone: 'neutral', label: 'Settings' },
  access: { tone: 'neutral', label: 'Access' },
  mcp: { tone: 'warn', label: 'MCP tool' },
  retention: { tone: 'neutral', label: 'Clean-up' },
  error: { tone: 'bad', label: 'Error' },
};

export function outcome(entry: Pick<AuditEntry, 'kind' | 'decision'> & Partial<AuditEntry>): {
  tone: Tone;
  label: string;
} {
  const key = entry.kind === 'decision' ? (entry.decision ?? entry.kind) : entry.kind;
  return OUTCOMES[key] ?? { tone: 'neutral', label: key || 'Event' };
}

/** The rule that decided, in words. */
export function rule(entry: Pick<AuditEntry, 'signals'>): string {
  const main = [...entry.signals].sort((a, b) => b.score - a.score)[0];
  return main ? `${categoryName(main.category)}: ${main.title}` : '';
}

const CATEGORIES: Record<string, string> = {
  destruction: 'Destruction',
  secrets: 'Secrets',
  exfiltration: 'Data leaving',
  remote_code: 'Unknown code',
  persistence: 'Persistence',
  guard_tampering: 'Changes to Hawkeye',
  privilege: 'Privileges',
  supply_chain: 'Packages',
  injection: 'Injection',
  scope: 'Outside the project',
  policy: 'Your rules',
  budget: 'Budget',
  behavior: 'Unusual behaviour',
};

export const categoryName = (id: string): string => CATEGORIES[id] ?? id;

export const count = (n: number, noun: string, many = `${noun}s`): string =>
  `${n.toLocaleString()} ${n === 1 ? noun : many}`;

export function ago(time: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(time)) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** `mcp__github__create_issue` is hard to read. */
export function toolName(tool: string | null): string {
  if (!tool) return '';
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  return mcp ? `${mcp[2]} (${mcp[1]})` : tool;
}

/** A date and a time a person can compare with their own notes. */
export const moment = (time: string): string =>
  new Date(time).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

/** The server marks code with backticks. In a sentence they only add noise. */
export const plain = (sentence: string | null | undefined): string =>
  (sentence ?? '').replace(/`([^`]+)`/g, '$1');
