import { describe, expect, it } from 'vitest';
import type { AuditEntry, SessionData, SettingsData } from './api';
import { duration, filterSessions } from './pages/sessions/list';
import { clean, fromLines, newRule, problems } from './pages/settings/rules';
import { ago, blast, count, left, outcome, risk, rule, toolName } from './protection';

describe('words', () => {
  it('names outcomes, also unknown ones', () => {
    expect(outcome({ kind: 'decision', decision: 'deny' })).toEqual({
      tone: 'bad',
      label: 'Blocked',
    });
    expect(outcome({ kind: 'injection', decision: 'allow' }).label).toBe('Alerted: injection');
    expect(outcome({ kind: 'new_kind', decision: null }).label).toBe('new_kind');
  });

  it('does not call an action allowed when the policy only watched, or the system held it', () => {
    const seen = { kind: 'decision', decision: 'allow' as const, detail: { would: 'deny' } };
    expect(outcome(seen)).toEqual({ tone: 'warn', label: 'Only observed' });
    expect(outcome({ ...seen, detail: { would: 'allow' } }).label).toBe('Allowed');
    expect(outcome({ kind: 'decision', decision: 'deny', tool: 'network' }).label).toBe(
      'Contained',
    );
  });

  it('gives a risk its limits, and never calls an unknown one low', () => {
    expect(risk(null)).toEqual({ tone: 'neutral', label: 'Risk not measured' });
    expect(risk(0).label).toBe('No risk found');
    expect(risk(0.5).tone).toBe('warn');
    expect(risk(0.85).tone).toBe('bad');
  });

  it('says how much would be touched, and where', () => {
    expect(blast(null)).toBeNull();
    expect(
      blast({ effect: 'destructive', environment: 'production', resources: ['ns/a'] }),
    ).toMatchObject({ line: 'Destroys ns/a in production' });
    expect(blast({ effect: 'write', resources: ['a', 'b'] })!.line).toBe('Changes 2 resources');
    expect(blast({ effect: 'write', resources: [] })!.line).toBe('Changes something not named');
    expect(blast({ effect: 'read', facts: { context: 'prod' } })).toMatchObject({
      line: 'Only reads',
      place: 'context prod',
    });
  });

  it('counts the time left, and says when it is over', () => {
    const now = Date.parse('2026-01-02T12:00:00Z');
    expect(left('2026-01-02T12:01:05Z', now)).toBe('1:05');
    expect(left('2026-01-02T14:03:00Z', now)).toBe('2 h 3 min');
    expect(left('2026-01-02T11:59:59Z', now)).toBeNull();
    expect(left(null, now)).toBeNull();
  });

  it('names the rule that decided', () => {
    const entry = (change: object) =>
      ({ detail: null, signals: [], score: null, ...change }) as unknown as AuditEntry;
    expect(rule(entry({ detail: { source: 'rule "no db"' } }))).toBe('rule "no db"');
    const signals = [
      { score: 0.2, category: 'scope', title: 'Outside' },
      { score: 0.9, category: 'secrets', title: 'Reads a key' },
    ];
    expect(rule(entry({ signals }))).toBe('Secrets: Reads a key');
    expect(rule(entry({}))).toBe('');
  });

  it('formats times, counts and tools', () => {
    const now = Date.parse('2026-01-02T12:00:00Z');
    expect(ago('2026-01-02T11:59:40Z', now)).toBe('just now');
    expect(ago('2026-01-02T11:15:00Z', now)).toBe('45 min ago');
    expect(ago('2026-01-02T09:00:00Z', now)).toBe('3 h ago');
    expect(count(1, 'alert')).toBe('1 alert');
    expect(count(2, 'alert')).toBe('2 alerts');
    expect(toolName('mcp__github__create_issue')).toBe('create_issue (github)');
  });
});

describe('sessions', () => {
  const used = (cost_usd: number | null) => ({ cost_usd }) as SessionData['usage'];
  const session = (id: string, change: Partial<SessionData>) =>
    ({
      id,
      objective: 'Fix the tests',
      agent: 'claude-code',
      started_at: '2026-01-01T10:00:00Z',
      ended_at: null,
      status: 'completed',
      total_actions: 0,
      final_drift_score: null,
      usage: used(null),
      ...change,
    }) as SessionData;
  const list = [
    session('a', { usage: used(1), final_drift_score: 90 }),
    session('b', { usage: used(0), started_at: '2026-01-02T10:00:00Z', status: 'recording' }),
    session('c', { objective: 'Write docs', agent: 'codex', final_drift_score: 20 }),
  ];
  const ids = (words: string, status: 'all' | 'recording', sort: 'date' | 'cost' | 'drift') =>
    filterSessions(list, { words, status, sort })
      .map((s) => s.id)
      .join('');

  it('filters and sorts', () => {
    expect(ids('', 'all', 'date')[0]).toBe('b');
    // An unknown cost comes after a known zero.
    expect(ids('', 'all', 'cost')).toBe('abc');
    expect(ids('', 'all', 'drift')).toBe('cab');
    expect(ids('', 'recording', 'date')).toBe('b');
    expect(ids('DOCS codex', 'all', 'date')).toBe('c');
    expect(ids('docs claude', 'all', 'date')).toBe('');
  });

  it('says how long it took', () => {
    const start = { started_at: '2026-01-01T10:00:00Z' };
    expect(duration({ ...start, ended_at: '2026-01-01T10:00:42Z' })).toBe('42 s');
    expect(duration({ ...start, ended_at: '2026-01-01T12:05:00Z' })).toBe('2 h 5 min');
  });
});

describe('settings', () => {
  const settings = (change: Partial<SettingsData> = {}): SettingsData => ({
    drift: {
      enabled: true,
      checkEvery: 5,
      provider: 'ollama',
      model: 'm',
      warningThreshold: 60,
      criticalThreshold: 30,
      contextWindow: 10,
    },
    guardrails: [],
    webhooks: [],
    ...change,
  });
  const rule = (type: string, config: Record<string, unknown>) => ({
    ...newRule(type, []),
    config,
  });

  it('drops what older versions wrote and renames their events', () => {
    const cleaned = clean(
      settings({
        guardrails: [rule('pii_filter', {}), rule('command_block', { patterns: ['x'] })],
        webhooks: [
          {
            enabled: true,
            url: 'https://a.example',
            events: ['guardrail_block', 'impact_block', 'task_complete'],
          },
        ],
      }),
    );
    expect(cleaned.guardrails.map((r) => r.type)).toEqual(['command_block']);
    expect(cleaned.webhooks![0]!.events).toEqual(['blocked']);
  });

  it('explains what cannot be saved', () => {
    expect(problems(settings())).toEqual([]);
    const wrong = settings({
      drift: { ...settings().drift, criticalThreshold: 70 },
      guardrails: [rule('command_block', { patterns: [] }), rule('cost_limit', {})],
      webhooks: [{ enabled: true, url: 'hooks.example', events: [] }],
    });
    expect(problems(wrong)).toHaveLength(4);
    const off = { ...rule('command_block', {}), enabled: false };
    expect(problems(settings({ guardrails: [off] }))).toEqual([]);
  });

  it('gives each new rule its own name and reads lists line by line', () => {
    const first = newRule('command_block', []);
    expect(newRule('command_block', [first]).name).toBe('command_block_2');
    expect(fromLines(' a \n\n b,c \n')).toEqual(['a', 'b,c']);
  });
});
