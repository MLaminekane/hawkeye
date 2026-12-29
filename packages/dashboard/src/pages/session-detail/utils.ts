import { DRIFT_LEVELS } from '@mklamine/hawkeye-core/drift-levels';
import type { Tone } from '../../components/ui';
import { toolName } from '../../protection';

export type DiffLine = { type: 'add' | 'remove' | 'same'; content: string; lineNum?: number };

const KINDS: Record<string, { label: string; tone?: Tone }> = {
  command: { label: 'Command' },
  file_write: { label: 'Write' },
  file_delete: { label: 'Delete' },
  file_read: { label: 'Read' },
  file_rename: { label: 'Rename' },
  llm_call: { label: 'Model' },
  api_call: { label: 'Tool' },
  decision: { label: 'Decision' },
  git_commit: { label: 'Git' },
  git_checkout: { label: 'Git' },
  git_push: { label: 'Git' },
  git_pull: { label: 'Git' },
  git_merge: { label: 'Git' },
  guardrail_trigger: { label: 'Rule', tone: 'warn' },
  guardrail_block: { label: 'Blocked', tone: 'bad' },
  drift_alert: { label: 'Drift', tone: 'warn' },
  session_start: { label: 'Start' },
  session_end: { label: 'End' },
  error: { label: 'Error', tone: 'bad' },
};

/** The word for a kind of action. A tone only where a person should look. */
export const kindOf = (type: string): { label: string; tone?: Tone } =>
  KINDS[type] ?? { label: type.replace(/_/g, ' ') };

export function parseDiffText(text: string): DiffLine[] {
  if (!text) return [];
  let lineNum = 0;
  return text.split('\n').map((line) => {
    if (line.startsWith('+ ') || line.startsWith('+\t')) {
      lineNum++;
      return { type: 'add', content: line.slice(2), lineNum };
    }
    if (line.startsWith('- ') || line.startsWith('-\t')) {
      return { type: 'remove', content: line.slice(2) };
    }
    if (line === '+' || line === '-') {
      if (line === '+') {
        lineNum++;
        return { type: 'add', content: '', lineNum };
      }
      return { type: 'remove', content: '' };
    }
    lineNum++;
    return { type: 'same', content: line, lineNum };
  });
}

export function computeSimpleDiff(before: string[], after: string[]): DiffLine[] {
  const result: DiffLine[] = [];

  if (before.length === 0 || (before.length === 1 && before[0] === '')) {
    after.forEach((line, i) => result.push({ type: 'add', content: line, lineNum: i + 1 }));
    return result;
  }

  if (after.length === 0 || (after.length === 1 && after[0] === '')) {
    before.forEach((line) => result.push({ type: 'remove', content: line }));
    return result;
  }

  const a = before.slice(0, 500);
  const b = after.slice(0, 500);
  const aSet = new Set(a);
  const bSet = new Set(b);

  let ai = 0;
  let bi = 0;
  let lineNum = 0;
  while (ai < a.length || bi < b.length) {
    if (ai < a.length && bi < b.length && a[ai] === b[bi]) {
      lineNum++;
      result.push({ type: 'same', content: a[ai], lineNum });
      ai++;
      bi++;
    } else if (bi < b.length && !aSet.has(b[bi])) {
      lineNum++;
      result.push({ type: 'add', content: b[bi], lineNum });
      bi++;
    } else if (ai < a.length && !bSet.has(a[ai])) {
      result.push({ type: 'remove', content: a[ai] });
      ai++;
    } else if (ai < a.length) {
      result.push({ type: 'remove', content: a[ai] });
      ai++;
    } else {
      lineNum++;
      result.push({ type: 'add', content: b[bi], lineNum });
      bi++;
    }
  }

  return result;
}

/** One line about an event. `details.ts` says the rest. */
export function getEventInfo(type: string, parsed: Record<string, unknown>): string {
  const text = (value: unknown): string => (value == null ? '' : String(value));
  switch (type) {
    case 'command': {
      const words = [parsed.command, ...((parsed.args as string[] | undefined) ?? [])];
      const failed = parsed.exitCode != null && parsed.exitCode !== 0;
      return words.map(text).join(' ').trim() + (failed ? `, exit code ${parsed.exitCode}` : '');
    }
    case 'file_write':
      return `Wrote ${shortenPath(text(parsed.path))}`;
    case 'file_delete':
      return `Deleted ${shortenPath(text(parsed.path))}`;
    case 'file_read':
      return `Read ${shortenPath(text(parsed.path))}`;
    case 'file_rename':
      return `Renamed ${shortenPath(text(parsed.oldPath))} to ${shortenPath(text(parsed.path))}`;
    case 'llm_call': {
      const tokens = Number(parsed.totalTokens || 0);
      const used = tokens > 0 ? `${tokens.toLocaleString('en-US')} tokens` : 'tokens not measured';
      return `${text(parsed.model) || 'Model not named'}, ${used}`;
    }
    case 'api_call': {
      const status = parsed.statusCode ? `, answered ${parsed.statusCode}` : '';
      const url = text(parsed.url);
      // A tool of the agent. Only the network recorder sees a method: do not make one up.
      if (parsed.tool) return [toolName(text(parsed.tool)), url].filter(Boolean).join(' ');
      return `${text(parsed.method)} ${url}`.trim() + status || 'Tool not named';
    }
    case 'guardrail_trigger':
    case 'guardrail_block': {
      // The id of the rule is in the details: here it would only repeat the sentence.
      return text(parsed.description || parsed.blockedAction || parsed.ruleName || 'Rule applied');
    }
    case 'drift_alert':
      return [parsed.score != null && `${parsed.score}/100`, parsed.reason]
        .filter(Boolean)
        .join(', ');
    case 'decision':
      return text(parsed.description);
    case 'session_start':
      return 'Session started';
    case 'session_end':
      return text(parsed.description) || 'Session ended';
    case 'git_commit':
      return ['commit', text(parsed.commitHash).slice(0, 7), text(parsed.message)]
        .filter(Boolean)
        .join(' ');
    case 'git_checkout':
      return `checkout ${text(parsed.branch)}`.trim();
    case 'git_push':
      return `push ${text(parsed.branch)}`.trim();
    case 'git_pull':
      return parsed.filesChanged ? `pull, ${parsed.filesChanged} files changed` : 'pull';
    case 'git_merge':
      return `merge ${text(parsed.targetBranch)}`.trim();
    case 'error': {
      const code = parsed.code ? `, code ${parsed.code}` : '';
      return `${text(parsed.message || parsed.description) || 'Error'}${code}`;
    }
    default:
      return type.replace(/_/g, ' ');
  }
}

export function getDriftColor(score: number | null): string {
  if (score == null) return 'text-hawk-text3';
  if (score >= DRIFT_LEVELS.warning) return 'text-hawk-green';
  if (score >= DRIFT_LEVELS.critical) return 'text-hawk-amber';
  return 'text-hawk-red';
}

export function getDriftLabel(score: number | null): string {
  if (score == null) return 'Unknown';
  if (score >= DRIFT_LEVELS.warning) return 'On track';
  if (score >= DRIFT_LEVELS.critical) return 'Needs attention';
  return 'Critical';
}

export function getDuration(start: string, end: string | null): string {
  const ms = (end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime();
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function formatRelativeTimestamp(iso: string): string {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return iso;

  const diffMs = Date.now() - time;
  const diffMinutes = Math.floor(diffMs / 60000);

  if (diffMinutes < 1) return 'just now';
  if (diffMinutes < 60) return `${diffMinutes}m ago`;

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;

  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function formatFullTimestamp(iso: string): string {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return iso;
  return time.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function shortenPath(p: string): string {
  const parts = p.split('/');
  if (parts.length <= 3) return p;
  return '…/' + parts.slice(-3).join('/');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)}KB`;
  return `${(bytes / 1048576).toFixed(1)}MB`;
}
