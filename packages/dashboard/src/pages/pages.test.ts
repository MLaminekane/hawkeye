/** What the pages compute. How they look is in `screens.test.tsx`. */

import { describe, expect, it } from 'vitest';
import type { GlobalStatsData, Waiting } from '../api';
import { readFilter, SHOW } from './activity/filters';
import { ending, sortRequests } from './approvals/order';
import { readBlocks, readSpans } from './journal/blocks';
import {
  costText,
  scoreText,
  tokensText,
  totalsSource,
  usageSource,
  recorded,
} from './sessions/measures';
import { ruleText } from './settings/rules';
import { alertState, bytes, localState, readPart } from './settings/status';

const NOW = Date.parse('2026-01-02T12:00:00Z');
const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString();

describe('approvals', () => {
  const request = (id: string, score: number) =>
    ({ id, score, created: at(-Number(id)) }) as Waiting;
  const list = [request('1', 0.6), request('2', 0.5), request('3', 0.99)];
  const ids = (order: 'risk' | 'new') =>
    sortRequests(list, order)
      .map((r) => r.id)
      .join('');

  it('puts first what is most dangerous, or what is latest', () => {
    expect(ids('risk')).toBe('312');
    expect(ids('new')).toBe('123');
  });

  it('does not say that a person refused when nobody answered', () => {
    expect(ending({ status: 'pending', scope: null, decidedBy: null }).label).toBe('No answer');
    expect(ending({ status: 'refused', scope: null, decidedBy: 'lea' }).label).toBe('Refused');
    expect(ending({ status: 'refused', scope: null, decidedBy: null }).label).toBe('Withdrawn');
    expect(ending({ status: 'used', scope: 'once', decidedBy: 'lea' }).label).toBe('Allowed, used');
  });
});

describe('activity', () => {
  const read = (text: string) => readFilter(new URLSearchParams(text));
  it('reads the filter in the address', () => {
    expect(read('')).toEqual({ show: 'held', query: { decision: 'deny,ask' } });
    expect(read('show=allow&tool=Bash').query).toEqual({ ...SHOW.allow!.query, tool: 'Bash' });
    expect(read('show=unknown').show).toBe('held');
  });
  it('shows everything about a linked session or rule', () => {
    expect(read('session=s1')).toEqual({ show: 'all', query: { session: 's1' } });
    expect(read('rule=secrets&show=held').query).toEqual({ decision: 'deny,ask', rule: 'secrets' });
  });
});

describe('a rule on one line', () => {
  const rule = (type: string, config: Record<string, unknown>) =>
    ruleText({ name: 'x', type, enabled: true, action: 'block', config });
  it('names its numbers, and leaves out what is not set', () => {
    expect(rule('cost_limit', { maxUsdPerSession: 5, maxUsdPerHour: 2 })).toBe(
      '$5 per session, $2 per hour',
    );
    expect(rule('token_limit', { maxTokensPerSession: 20000 })).toBe('20,000 per session');
    expect(rule('network_lock', { blockedHosts: ['a.test', 'b.test'] })).toBe('a.test, b.test');
  });
});

describe('the report', () => {
  it('reads titles, lists and tables', () => {
    const text =
      '# Week\n\n- one\n- two\n\n| Agent | Refused |\n| --- | ---: |\n| `a\\|b` | 3 |\n\n---\n\nEnd\nhere\n';
    expect(readBlocks(text)).toEqual([
      { kind: 'title', level: 1, text: 'Week' },
      { kind: 'list', items: ['one', 'two'] },
      { kind: 'table', head: ['Agent', 'Refused'], rows: [['`a|b`', '3']] },
      { kind: 'text', text: 'End here' },
    ]);
    expect(readSpans('run `x` now')).toEqual([
      { code: false, text: 'run ' },
      { code: true, text: 'x' },
      { code: false, text: ' now' },
    ]);
  });
});

describe('numbers of the sessions', () => {
  const usage = {
    responses: 3,
    tokens: 1000,
    cached_tokens: 800,
    cost_usd: 1,
    last_at: null,
    left_out: 0,
    counted_twice: false,
    guessed_models: [] as string[],
  };
  const stats = {
    total_sessions: 4,
    measured_sessions: 0,
    scored_sessions: 0,
    corrected_sessions: 0,
  } as GlobalStatsData;

  it('never writes an unknown value as a number', () => {
    expect([costText(null), tokensText(null), scoreText(null)]).toEqual(
      Array(3).fill('Not measured'),
    );
    expect([costText(0), tokensText(0), scoreText(0)]).toEqual(['$0.00', '0', '0/100']);
  });

  it('says why a cost is unknown, estimated or corrected', () => {
    const source = (change: Partial<typeof usage> | { cost_usd: null }) =>
      usageSource({ model: 'm', usage: { ...usage, ...change } });
    expect(source({})).toContain('Not a bill');
    expect(source({ responses: 0, cost_usd: null })).toContain('unknown');
    // 78 dollars and no token: the number that started all this.
    expect(source({ responses: 0, cost_usd: 78 })).toContain('cannot be checked');
    expect(source({ counted_twice: true, left_out: 2 })).toMatch(/twice.*2 counts/);
    expect(source({ guessed_models: ['new-model'] })).toMatch(/new-model has no known price/);
  });

  it('says what the steps of a recording are, so that two counts do not look wrong', () => {
    const counts = {
      events: 538,
      actions: 341,
      commands: 120,
      writes: 8,
      files: 6,
      blocked: 0,
      errors: 3,
    };
    const text = recorded({ counts, usage: { ...usage, responses: 180, left_out: 1 } });
    expect(text).toBe(
      '538 steps recorded: 341 actions, 181 counts of model usage, 3 errors and 13 notes.',
    );
  });

  it('says what a total is about', () => {
    expect(totalsSource(stats)).toContain('the total cost is unknown. No session was scored');
    expect(totalsSource({ ...stats, measured_sessions: 1 })).toContain('1 of 4 sessions');
    expect(totalsSource({ ...stats, total_sessions: 0 })).toBe('No session yet.');
  });
});

describe('settings', () => {
  it('never calls ready what nobody tried', () => {
    expect(alertState(null)).toEqual({ tone: 'neutral', label: 'Never tested' });
    expect(alertState({ time: at(0), problem: '404' }).tone).toBe('bad');
    expect(alertState({ time: at(0), problem: null }).label).toBe('Worked');
  });
  it('treats a model that is not running as a choice', () => {
    const off = localState('ollama', 'llama3', { available: false, models: [] });
    expect(off).toMatchObject({ tone: 'neutral', command: 'ollama serve' });
    const on = { available: true, models: ['llama3:latest'] };
    expect(localState('ollama', 'llama3', on).tone).toBe('good');
    expect(localState('ollama', 'other', on).command).toBe('ollama pull other');
    // The name comes from a settings file: it must not carry a second command.
    expect(localState('ollama', 'x; rm -rf ~', on).command).toBeUndefined();
  });
  it('reads the part and the sizes', () => {
    expect(readPart('access')).toBe('access');
    expect(readPart('nothing')).toBe('protection');
    expect([bytes(null), bytes(10), bytes(2_097_152)]).toEqual([
      'Not created yet',
      '1 KB',
      '2.0 MB',
    ]);
  });
});
