/** What the settings page knows about rules. No React here. */

import type { SettingsData } from '../../api';

export type Rule = SettingsData['guardrails'][number];

interface Field {
  key: string;
  label: string;
  kind: 'list' | 'number';
  hint?: string;
}

export const RULE_TYPES: Record<
  string,
  { label: string; help: string; fields: Field[]; decides: boolean }
> = {
  command_block: {
    label: 'Commands',
    help: 'Commands that match. * stands for anything.',
    fields: [{ key: 'patterns', label: 'Commands', kind: 'list', hint: 'terraform destroy*' }],
    decides: true,
  },
  review_gate: {
    label: 'Commands to approve',
    help: 'A person always decides about these.',
    fields: [{ key: 'patterns', label: 'Commands', kind: 'list', hint: 'npm publish*' }],
    decides: false,
  },
  file_protect: {
    label: 'Files',
    help: 'Files the agent may not read or change.',
    fields: [{ key: 'paths', label: 'Files', kind: 'list', hint: 'billing/**' }],
    decides: true,
  },
  directory_scope: {
    label: 'Folders',
    help: 'Folders that are off limits, or the only ones allowed outside the project.',
    fields: [
      { key: 'blockedDirs', label: 'Off limits', kind: 'list', hint: '/srv/data' },
      { key: 'allowedDirs', label: 'Allowed outside the project', kind: 'list' },
    ],
    decides: true,
  },
  network_lock: {
    label: 'Network',
    help: 'With a list of allowed hosts, every other host is refused.',
    fields: [
      { key: 'allowedHosts', label: 'Only these hosts', kind: 'list', hint: 'github.com' },
      { key: 'blockedHosts', label: 'Never these hosts', kind: 'list' },
    ],
    decides: true,
  },
  cost_limit: {
    label: 'Budget',
    help: 'In dollars, from the token usage that the agent reports.',
    fields: [
      { key: 'maxUsdPerSession', label: 'Per session', kind: 'number' },
      { key: 'maxUsdPerHour', label: 'Per hour', kind: 'number' },
    ],
    decides: true,
  },
  token_limit: {
    label: 'Tokens',
    help: 'Tokens per session.',
    fields: [{ key: 'maxTokensPerSession', label: 'Per session', kind: 'number' }],
    decides: true,
  },
};

export const ACTIONS = [
  { value: 'block', label: 'Block' },
  { value: 'ask', label: 'Ask a person' },
  { value: 'warn', label: 'Record only' },
];

export const ALERT_EVENTS: Record<string, string> = {
  blocked: 'An action was blocked',
  approval_needed: 'A person is needed',
  injection: 'An injection was found',
  drift: 'A session drifts',
  budget: 'A budget step was passed',
  mcp_changed: 'An MCP tool changed',
  settings_changed: 'Agent settings changed',
  honeytoken: 'A honeytoken was used',
  protection_off: 'A hook disappeared',
  audit_broken: 'The audit log was changed',
  report: 'Report asked with --webhook',
};

/** Names used by older versions. */
const OLD_EVENTS: Record<string, string> = {
  guardrail_block: 'blocked',
  impact_block: 'blocked',
  review_gate: 'approval_needed',
  drift_critical: 'drift',
};

/** Leaves out what older versions wrote and nothing reads any more. */
export function clean(data: SettingsData): SettingsData {
  return {
    ...data,
    guardrails: (data.guardrails ?? []).filter((rule) => rule.type in RULE_TYPES),
    webhooks: (data.webhooks ?? []).map((hook) => ({
      ...hook,
      events: [...new Set((hook.events ?? []).map((name) => OLD_EVENTS[name] ?? name))].filter(
        (name) => name in ALERT_EVENTS,
      ),
    })),
  };
}

export function newRule(type: string, existing: Rule[]): Rule {
  let name = type;
  for (let n = 2; existing.some((rule) => rule.name === name); n++) name = `${type}_${n}`;
  return { name, type, enabled: true, action: 'block', config: {} };
}

export const toLines = (value: unknown): string =>
  Array.isArray(value) ? value.filter((item) => typeof item === 'string').join('\n') : '';

export const fromLines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** A rule on one line: its lists, and its numbers with their names. */
export const ruleText = ({ type, config }: Rule): string =>
  RULE_TYPES[type]!.fields.map(({ key, kind, label }) => {
    const value = config[key];
    if (kind === 'list') return fromLines(toLines(value)).join(', ');
    if (typeof value !== 'number') return '';
    const amount = value.toLocaleString('en-US');
    return `${type === 'cost_limit' ? `$${amount}` : amount} ${label.toLowerCase()}`;
  })
    .filter(Boolean)
    .join(', ');

/** Shown before saving, next to the button. The server checks again. */
export function problems(data: SettingsData): string[] {
  const found: string[] = [];
  const { warningThreshold, criticalThreshold } = data.drift;
  if (!(warningThreshold > criticalThreshold))
    found.push('The warning score must be higher than the critical score.');
  for (const hook of data.webhooks ?? [])
    if (!/^https?:\/\/\S+$/.test(hook.url)) found.push('An alert needs an https address.');
  for (const rule of data.guardrails)
    if (
      rule.enabled &&
      !RULE_TYPES[rule.type]!.fields.some(({ key }) => {
        const value = rule.config[key];
        return Array.isArray(value) ? value.length > 0 : typeof value === 'number' && value > 0;
      })
    )
      found.push(`The rule ${rule.name} is empty.`);
  return [...new Set(found)];
}
