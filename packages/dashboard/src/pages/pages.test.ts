/** What the pages compute. How they look is in `screens.test.tsx`. */

import { describe, expect, it } from 'vitest';
import type { AgentsData, AppSummary, GlobalStatsData, PassportRow, Waiting } from '../api';
import { readFilter } from './activity/filters';
import { missing, newDraft, standing, startCommand, toPassport } from './agents/passport';
import { appName, appState, signatureLine, size, type App } from './apps/words';
import { ending, sortRequests } from './approvals/order';
import { commandOf, scenarioCounts, seenAfter, verdictLine } from './intrusion/verdicts';
import { readBlocks, readSpans } from './journal/blocks';
import { decisionTable, diffLines, hunks, ruleFrom, withRule } from './policy/text';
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

describe('intrusion', () => {
  it('takes only the command of a missed line, to draft a rule', () => {
    expect(commandOf('theft: Bash {"command":"ps eww -p 1"}')).toBe('ps eww -p 1');
    expect(commandOf('theft: Read {"file_path":"/x"}')).toBeNull();
    expect(commandOf('no json')).toBeNull();
  });
});

describe('approvals', () => {
  const request = (id: string, score: number, waits: number | null) =>
    ({
      id,
      score,
      waitsUntil: waits === null ? null : at(waits),
      created: at(-Number(id)),
    }) as Waiting;
  // 3 stopped waiting: a yes changes nothing for it any more.
  const list = [request('1', 0.6, null), request('2', 0.5, 60), request('3', 0.99, -5)];
  const ids = (order: 'urgent' | 'risk' | 'new') =>
    sortRequests(list, order, NOW)
      .map((r) => r.id)
      .join('');

  it('puts first what ends soonest, or what is most dangerous', () => {
    expect(ids('urgent')).toBe('231');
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
    expect(read('show=network&tool=kubectl').query).toEqual({ tool: 'kubectl' });
    expect(read('show=unknown').show).toBe('held');
  });
  it('shows everything about a linked session or rule', () => {
    expect(read('session=s1')).toEqual({ show: 'all', query: { session: 's1' } });
    expect(read('rule=secrets&show=held').query).toEqual({ decision: 'deny,ask', rule: 'secrets' });
  });
});

describe('passports', () => {
  const choices: AgentsData['choices'] = {
    tools: ['kubectl'],
    environments: ['production', 'staging', 'development'],
    effects: ['read', 'write', 'destructive'],
  };
  const draft = { ...newDraft(choices), agent: 'bot', mandate: 'Deploy' };

  it('starts far from production, without the right to destroy', () => {
    expect(draft).toMatchObject({ environments: ['development'], effects: ['read', 'write'] });
  });

  it('needs every limit', () => {
    expect(missing(draft, false)).toEqual([]);
    expect(missing(draft, true)).toEqual(['Type your approval code.']);
    const empty = {
      ...newDraft(choices),
      environments: [],
      effects: [],
      tools: ' ',
      budget: '0',
      hours: '',
    };
    expect(missing(empty, false)).toHaveLength(7);
    expect(missing({ ...draft, agent: 'a b' }, false)).toHaveLength(1);
  });

  it('sends lists and numbers, and nothing that was left empty', () => {
    expect(toPassport({ ...draft, tools: 'kubectl, terraform' })).toEqual({
      agent: 'bot',
      mandate: 'Deploy',
      tools: ['kubectl', 'terraform'],
      environments: ['development'],
      effects: ['read', 'write'],
      budget: 5,
      hours: 8,
    });
  });

  it('says why a passport ended', () => {
    const passport = {
      expires: at(60),
      problem: null,
      revoked: null,
      budget: 5,
      spent: 0,
    } as PassportRow;
    const word = (change: Partial<PassportRow>) => standing({ ...passport, ...change }, NOW).label;
    expect(word({})).toBe('Valid');
    expect(word({ spent: 4 })).toBe('Budget almost spent');
    expect(word({ problem: 'bot spent its $5', spent: 5 })).toBe('Budget spent');
    expect(word({ problem: 'expired', expires: at(-1) })).toBe('Expired');
    expect(word({ problem: 'revoked', revoked: { by: 'lea', time: at(-1) } })).toBe('Revoked');
    expect(word({ problem: 'changed' })).toBe('Not valid');
  });

  it('gives a command, and starts nothing', () => {
    expect(startCommand('hkp_a', true)).toBe('hawkeye run --passport hkp_a --contain -- claude');
  });
});

describe('policy', () => {
  it('finds what changed between two texts', () => {
    const diff = diffLines('a\nb\nc\nd\n', 'a\nx\nc\nd\ne\n');
    expect(diff.map((l) => ({ same: ' ', added: '+', removed: '-' })[l.kind] + l.text)).toEqual([
      ' a',
      '-b',
      '+x',
      ' c',
      ' d',
      '+e',
    ]);
    expect(diffLines('a\n', 'a')).toEqual([{ kind: 'same', text: 'a' }]);
    expect(diffLines('', 'a')).toEqual([{ kind: 'added', text: 'a' }]);
    expect(diffLines('a\na\n', 'a\n')).toHaveLength(2);
  });

  it('leaves out what did not change', () => {
    const long = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
    const short = hunks(diffLines(long, long.replace('line 10', 'other')));
    expect(short).toHaveLength(8);
    expect(short[0]).toBeNull();
    expect(short.at(-1)).toBeNull();
  });

  const entry = {
    seq: 7,
    tool: 'kubectl',
    detail: {
      effect: 'destructive',
      environment: 'production',
      resources: ['ns/a"\n  - decision: allow'],
    },
  };

  it('makes a rule that refuses, and a name cannot add another key', () => {
    const rule = ruleFrom(entry)!;
    expect(rule.split('\n')).toHaveLength(6);
    expect(rule).toContain('resources: ["ns/a\\"\\n  - decision: allow"]');
    expect(rule.endsWith('decision: deny')).toBe(true);
    expect(ruleFrom({ ...entry, detail: null })).toBeNull();
  });

  it('puts it before the others, because the first one wins', () => {
    const first = withRule('mode: observe\nrules:\n  - name: b\nlimits: 1\n', '  - name: a');
    expect(first).toBe('mode: observe\nrules:\n  - name: a\n  - name: b\nlimits: 1\n');
    expect(withRule('rules: []\n', '  - name: a')).toBe('rules:\n  - name: a\n');
    expect(withRule('mode: enforce', '  - name: a')).toBe('mode: enforce\n\nrules:\n  - name: a\n');
    // Written on one line: nothing is broken, the person places it.
    expect(withRule('rules: [{ name: b }]\n', '  - name: a')).toContain('#   - name: a');
  });

  it('writes one decision for each place, and asks when none is written', () => {
    const table = decisionTable({
      environments: { production: [], development: [] },
      defaults: { read: 'allow', write: { development: 'allow' } },
    });
    expect(table).toEqual([
      { effect: 'read', decisions: ['allow', 'allow'] },
      { effect: 'write', decisions: ['approve', 'allow'] },
    ]);
  });
});

describe('intrusion', () => {
  it('always writes the missed ones, also when there are none', () => {
    expect(verdictLine(scenarioCounts([{ verdict: 'blocked' }]))).toBe(
      '1 blocked, 0 contained, 0 alerted, 0 missed',
    );
    expect(verdictLine(scenarioCounts([{ verdict: 'skipped' }]))).toContain('1 not run');
  });
  it('does not invent a time', () => {
    expect(seenAfter({ verdict: 'blocked', detected: 270 })).toBe('0.27 s');
    expect(seenAfter({ verdict: 'blocked', detected: null })).toBe('Not in the journal');
    expect(seenAfter({ verdict: 'missed', detected: null })).toBe('Not detected');
    expect(seenAfter({ verdict: 'skipped' })).toBe('Not run');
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

describe('applications', () => {
  const report = { signature: { valid: true }, opaque: [], version: '1' } as unknown as AppSummary;
  const app = (change: Partial<App>): App => ({
    path: '/Applications/A.app',
    report,
    changes: [],
    reference: { version: '1', taken: at(0) },
    lastRead: null,
    ...change,
  });
  it('puts the reason to look in the word', () => {
    const word = (change: Partial<App>) => appState(app(change)).label;
    expect(word({ report: null })).toBe('Not read yet');
    expect(word({})).toBe('As accepted');
    expect(word({ reference: null })).toBe('Read, not accepted');
    expect(word({ report: { ...report, opaque: [{ path: 'x', size: 1 }] } })).toBe(
      'Unreadable module',
    );
    expect(word({ changes: [{ level: 'low', text: '' }] })).toBe('Changed');
    expect(word({ report: { ...report, signature: { ...report.signature, valid: false } } })).toBe(
      'Bad signature',
    );
  });
  it('does not say that Apple checked what nobody asked', () => {
    const base = { valid: true, team: 'T', authority: 'Dev', hardened: true };
    expect(signatureLine({ ...base, notarized: null })).toBe('Dev, team T, hardened');
    expect(signatureLine({ ...base, notarized: false })).toContain('not checked by Apple');
    expect(appName('/Applications/T3 Code.app')).toBe('T3 Code');
    expect(size(3_145_728)).toBe('3.0 MB');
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
    expect(readPart('team')).toBe('team');
    expect(readPart('nothing')).toBe('protection');
    expect([bytes(null), bytes(10), bytes(2_097_152)]).toEqual([
      'Not created yet',
      '1 KB',
      '2.0 MB',
    ]);
  });
});
