/** What the hooks of a project really cover. No React here. */

import type { Tone } from '../../components/ui';
import type { Hook, Scope, Target } from '../../manage';

export const AGENTS: { target: Target; name: string }[] = [
  { target: 'claude', name: 'Claude Code' },
  { target: 'codex', name: 'Codex' },
];

/** Codex has one file for a project: it cannot tell apart what is shared and what is not. */
export const SCOPES: Record<Target, { value: Scope; label: string; why: string }[]> = {
  claude: [
    {
      value: 'local',
      label: 'This project, only for you',
      why: 'Written in .claude/settings.local.json, which Git does not share.',
    },
    {
      value: 'project',
      label: 'This project, for everybody',
      why: 'Written in .claude/settings.json, shared through Git. Each person needs Hawkeye installed.',
    },
    {
      value: 'user',
      label: 'Every project of this machine',
      why: 'Written in the settings of your account.',
    },
  ],
  codex: [
    { value: 'project', label: 'This project', why: 'Written in .codex/hooks.json.' },
    {
      value: 'user',
      label: 'Every project of this machine',
      why: 'Written in the settings of your account.',
    },
  ],
};

export const place = (target: Target, scope: Scope | undefined): string =>
  SCOPES[target].find((s) => s.value === (scope ?? 'user'))?.label ?? 'This project';

export interface Check {
  tone: Tone;
  label: string;
  detail: string;
}

/** The hooks that count for one agent: those of the project, and those of the account. */
export function checked(target: Target, own: Hook[], everywhere: Hook[]): Check {
  const all = [...own, ...everywhere].filter((h) => h.target === target);
  const working = all.filter((h) => h.guards && !h.problem);
  const broken = all.find((h) => h.problem);
  if (working.length === 0)
    return broken
      ? { tone: 'bad', label: 'Broken', detail: broken.problem ?? '' }
      : { tone: 'neutral', label: 'Not checked', detail: 'Its actions run without a check.' };
  const from = own.some((h) => working.includes(h)) ? '' : ' By the hooks of your account.';
  // Said for Codex too: it has no way to refuse when the hook itself fails.
  if (!working.some((h) => h.failsClosed))
    return {
      tone: 'warn',
      label: 'Checked',
      detail: `If the hook itself fails, the action runs anyway.${from}`,
    };
  return {
    tone: 'good',
    label: 'Checked',
    detail: `Each action is checked before it runs.${from}`,
  };
}
