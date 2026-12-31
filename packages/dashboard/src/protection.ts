/** Turns the state of the protection into words. No React here. */

import type { AuditEntry, Cover, Level, PostureItem, Waiting } from './api';
import type { Tone } from './components/ui';

/** How a level looks. The word is always written: the colour only helps. */
export const LEVELS: Record<Level, { tone: Tone; label: string }> = {
  protected: { tone: 'good', label: 'Protected' },
  partial: { tone: 'warn', label: 'Partly protected' },
  observing: { tone: 'warn', label: 'Observing' },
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
  watched: { tone: 'warn', label: 'Only observes' },
  none: { tone: 'neutral', label: 'Not covered' },
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/** What a governed command would touch, said the same way in a request and in the journal. */
export interface Blast {
  effect: string;
  environment: string;
  place: string;
  resources: string[];
  /** One sentence: how much, and where. */
  line: string;
}

const EFFECTS: Record<string, string> = {
  read: 'Only reads',
  write: 'Changes',
  destructive: 'Destroys',
  exposure: 'Opens access to',
  unknown: 'Unknown effect on',
};

export function blast(detail: Record<string, unknown> | null | undefined): Blast | null {
  const effect = text(detail?.effect);
  if (!detail || !effect) return null;
  const environment = text(detail.environment);
  const facts = (detail.facts ?? {}) as Record<string, unknown>;
  const resources = list(detail.resources);
  const what =
    resources.length === 0
      ? effect === 'read'
        ? ''
        : ' something not named'
      : resources.length === 1
        ? ` ${resources[0]}`
        : ` ${count(resources.length, 'resource')}`;
  return {
    effect,
    environment,
    place: Object.entries(facts)
      .map(([name, value]) => `${name} ${String(value)}`)
      .join(', '),
    resources,
    line: `${EFFECTS[effect] ?? effect}${what}${environment ? ` in ${environment}` : ''}`,
  };
}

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
  result: { tone: 'neutral', label: 'Result' },
  retention: { tone: 'neutral', label: 'Clean-up' },
  error: { tone: 'bad', label: 'Error' },
  team: { tone: 'neutral', label: 'Machine' },
  machine: { tone: 'warn', label: 'This machine' },
};

export function outcome(entry: Pick<AuditEntry, 'kind' | 'decision'> & Partial<AuditEntry>): {
  tone: Tone;
  label: string;
} {
  const decided = entry.kind === 'decision' || entry.kind === 'team';
  // The policy only watched: this action went through, and would not have when it blocks.
  if (decided && entry.decision === 'allow' && /^(approve|deny)$/.test(text(entry.detail?.would)))
    return { tone: 'warn', label: 'Only observed' };
  // The system itself held a contained session.
  if (decided && entry.decision === 'deny' && entry.tool === 'network')
    return { tone: 'bad', label: 'Contained' };
  const key = decided ? (entry.decision ?? entry.kind) : entry.kind;
  return OUTCOMES[key] ?? { tone: 'neutral', label: key || 'Event' };
}

/** The rule that decided, in words. */
export function rule(entry: Pick<AuditEntry, 'detail' | 'signals' | 'score'>): string {
  const source = text(entry.detail?.source);
  if (source) return source;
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

/** What a person is asked when one answer can settle the cause of a refusal. */
export function offerQuestion(offers: Waiting['offers']): string {
  const texts = offers.filter((o) => o.kind === 'text').length;
  const hosts = offers.length - texts;
  const text = texts === 1 ? 'Is this text harmless?' : 'Are these texts harmless?';
  const host = `May this project send data to ${hosts === 1 ? 'this host' : 'these hosts'}?`;
  return [...(texts > 0 ? [text] : []), ...(hosts > 0 ? [host] : [])].join(' ');
}
