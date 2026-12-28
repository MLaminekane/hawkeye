/** Turns the state of the protection into words. No React here. */

import type { AuditEntry, OverviewData } from './api';
import type { Tone } from './components/ui';

export interface Headline {
  tone: Tone;
  title: string;
  /** What is wrong and what to do, most serious first. */
  problems: { tone: Tone; text: string; command?: string }[];
}

const AGENTS = { claude: 'Claude Code', codex: 'Codex' } as const;

export function headline(data: OverviewData): Headline {
  const problems: Headline['problems'] = [];
  const team = data.team ?? [];
  const guarded = [...new Set(data.hooks.filter((h) => h.guards).map((h) => h.target))];

  for (const hook of data.hooks)
    if (hook.problem)
      problems.push({ tone: 'bad', text: `${AGENTS[hook.target]} hooks: ${hook.problem}` });
  if (guarded.length === 0 && team.length === 0)
    problems.push({
      tone: 'bad',
      text: 'No agent is checked in this project.',
      command: 'hawkeye hooks install',
    });
  for (const { name, broken } of team)
    if (broken) problems.push({ tone: 'bad', text: `The log of ${name} was changed: ${broken}.` });
  const watching = team.filter((m) => m.mode === 'observe').map((m) => m.name);
  if (watching.length > 0)
    problems.push({ tone: 'warn', text: `Only observed, not blocked: ${watching.join(', ')}.` });
  if (data.policy.problem)
    problems.push({
      tone: 'bad',
      text: `Your rules cannot be read, so only the built-in protections apply. ${data.policy.problem}`,
    });
  if (!data.audit.ok)
    problems.push({
      tone: 'bad',
      text: `The audit log was changed from outside. ${data.audit.problem ?? ''}`.trim(),
      command: 'hawkeye audit verify',
    });
  if (data.policy.failMode === 'open')
    problems.push({
      tone: 'warn',
      text: 'Actions go through when Hawkeye cannot answer (failMode is open).',
    });
  if (data.hooks.some((h) => h.guards && !h.failsClosed && h.target === 'claude'))
    problems.push({
      tone: 'warn',
      text: 'Claude Code runs the tool when the hook fails.',
      command: 'hawkeye hooks install',
    });
  if (data.policy.untrusted.length > 0)
    problems.push({
      tone: 'warn',
      text: `Settings of this project are ignored until a person accepts them: ${data.policy.untrusted.join(', ')}.`,
      command: 'hawkeye policy trust',
    });
  if (data.outbox.failing > 0)
    problems.push({
      tone: 'warn',
      text: `${count(data.outbox.failing, 'alert')} could not be sent yet.`,
      command: 'hawkeye monitor --test-alert',
    });

  if (data.frozen)
    problems.push({
      tone: 'warn',
      text: `Every change is frozen by ${data.frozen.by}: ${data.frozen.reason}. Agents can still read.`,
      command: 'hawkeye unfreeze',
    });

  if (data.stops.some((s) => s.target === '*'))
    return { tone: 'bad', title: 'Everything is stopped', problems };
  if (problems.some((p) => p.tone === 'bad'))
    return {
      tone: 'bad',
      title:
        guarded.length === 0 && team.length === 0 ? 'Not protected' : 'Protection needs attention',
      problems,
    };
  return {
    tone: problems.length > 0 ? 'warn' : 'good',
    title:
      team.length > 0
        ? `Following ${count(team.length, 'machine')}`
        : `Protected: ${guarded.map((target) => AGENTS[target]).join(' and ')}`,
    problems,
  };
}

const OUTCOMES: Record<string, { tone: Tone; label: string }> = {
  deny: { tone: 'bad', label: 'Blocked' },
  ask: { tone: 'warn', label: 'Asked' },
  allow: { tone: 'good', label: 'Allowed' },
  injection: { tone: 'warn', label: 'Injection' },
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
};

export function outcome(entry: Pick<AuditEntry, 'kind' | 'decision'>): {
  tone: Tone;
  label: string;
} {
  const decided = entry.kind === 'decision' || entry.kind === 'team';
  const key = decided ? (entry.decision ?? entry.kind) : entry.kind;
  return OUTCOMES[key] ?? { tone: 'neutral', label: key || 'Event' };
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

export const count = (n: number, noun: string): string =>
  `${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}`;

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
