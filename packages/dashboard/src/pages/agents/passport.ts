import type { AgentsData, NewPassport, PassportRow } from '../../api';
import type { Tone } from '../../components/ui';

export interface Draft {
  agent: string;
  mandate: string;
  tools: string;
  environments: string[];
  effects: string[];
  budget: string;
  hours: string;
  model: string;
  code: string;
}

/** Starts small: a person widens a right on purpose. */
export const newDraft = (choices: AgentsData['choices']): Draft => ({
  agent: '',
  mandate: '',
  tools: 'kubectl',
  // The first environment of a policy is the most serious one: never chosen for the person.
  environments: choices.environments.slice(-1),
  effects: ['read', 'write'],
  budget: '5',
  hours: '8',
  model: '',
  code: '',
});

const names = (text: string): string[] => text.split(/[\s,]+/).filter(Boolean);

export function missing(draft: Draft, needsCode: boolean): string[] {
  const out: string[] = [];
  if (!/^[\w.@-]+$/.test(draft.agent.trim())) out.push('Name the agent, without spaces.');
  if (!draft.mandate.trim()) out.push('Say what it is sent to do.');
  if (names(draft.tools).length === 0) out.push('Give at least one tool.');
  if (draft.environments.length === 0) out.push('Choose where it may work.');
  if (draft.effects.length === 0) out.push('Choose what it may do.');
  if (!(Number(draft.budget) > 0)) out.push('Give a budget in dollars.');
  if (!(Number(draft.hours) > 0 && Number(draft.hours) <= 8760)) out.push('Give a duration.');
  if (needsCode && !draft.code) out.push('Type your approval code.');
  return out;
}

export const toPassport = (draft: Draft): NewPassport => ({
  agent: draft.agent.trim(),
  mandate: draft.mandate.trim(),
  tools: names(draft.tools),
  environments: draft.environments,
  effects: draft.effects,
  budget: Number(draft.budget),
  hours: Number(draft.hours),
  ...(draft.model.trim() ? { model: draft.model.trim() } : {}),
  ...(draft.code ? { code: draft.code } : {}),
});

/** The word follows what the engine says, not only the date. */
export function standing(passport: PassportRow, now = Date.now()): { tone: Tone; label: string } {
  if (passport.revoked) return { tone: 'neutral', label: 'Revoked' };
  if (/ spent its /.test(passport.problem ?? '')) return { tone: 'bad', label: 'Budget spent' };
  if (Date.parse(passport.expires) <= now) return { tone: 'neutral', label: 'Expired' };
  if (passport.problem) return { tone: 'bad', label: 'Not valid' };
  if (passport.budget && passport.spent >= passport.budget * 0.8)
    return { tone: 'warn', label: 'Budget almost spent' };
  return { tone: 'good', label: 'Valid' };
}

/** A token contains only letters, digits, `_` and `-`: nothing to quote. */
export const startCommand = (token: string, contained: boolean): string =>
  `hawkeye run --passport ${token}${contained ? ' --contain' : ''} -- claude`;
