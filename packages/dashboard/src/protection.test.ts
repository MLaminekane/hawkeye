import { describe, expect, it } from 'vitest';
import type { OverviewData, SessionData, SettingsData } from './api';
import { duration, filterSessions } from './pages/sessions/list';
import { clean, fromLines, newRule, problems } from './pages/settings/rules';
import { ago, count, headline, outcome, toolName } from './protection';

const overview = (change: Partial<OverviewData> = {}): OverviewData => ({
  project: '/p',
  days: 1,
  counts: { allowed: 0, asked: 0, denied: 0, injections: 0, byCategory: {} },
  hooks: [{ target: 'claude', scope: 'user', guards: true, failsClosed: true, problem: null }],
  policy: { failMode: 'closed', problem: null, untrusted: [], alerts: 0 },
  monitor: true,
  audit: { ok: true, entries: 0, problem: null },
  outbox: { waiting: 0, failing: 0 },
  stops: [],
  approvals: [],
  recent: [],
  sessions: [],
  ...change,
});

describe('headline', () => {
  it('is green only when an agent is checked and nothing is wrong', () => {
    expect(headline(overview())).toMatchObject({ tone: 'good', problems: [] });
    expect(headline(overview({ hooks: [] }))).toMatchObject({
      tone: 'bad',
      title: 'Not protected',
    });
  });

  it('never says protected when the hooks are broken or the log was changed', () => {
    const broken = overview({
      hooks: [
        { target: 'claude', scope: 'user', guards: false, failsClosed: false, problem: 'damaged' },
      ],
    });
    expect(headline(broken).title).toBe('Not protected');
    const changed = overview({ audit: { ok: false, entries: 9, problem: 'Entry 4 was changed' } });
    expect(headline(changed).tone).toBe('bad');
    const rules = overview({ policy: { ...overview().policy, problem: 'config.json' } });
    expect(headline(rules).tone).toBe('bad');
  });

  it('warns when the agent goes on without Hawkeye', () => {
    const open = overview({ policy: { ...overview().policy, failMode: 'open' } });
    expect(headline(open).tone).toBe('warn');
    const codex = overview({
      hooks: [{ target: 'codex', scope: 'user', guards: true, failsClosed: false, problem: null }],
    });
    // Codex has no other mode: it is written in the health check, not repeated as an alarm.
    expect(headline(codex)).toMatchObject({ tone: 'good', title: 'Protected: Codex' });
  });

  it('speaks of machines on a team server, where no agent runs', () => {
    const machine = { name: 'laptop', seen: '', mode: 'enforce', broken: null };
    const team = (change: object) => overview({ hooks: [], team: [{ ...machine, ...change }] });
    expect(headline(team({}))).toMatchObject({ tone: 'good', title: 'Following 1 machine' });
    expect(headline(team({ mode: 'observe' })).tone).toBe('warn');
    expect(headline(team({ broken: 'entry 4' })).tone).toBe('bad');
  });

  it('puts a general stop first', () => {
    const stops = [{ target: '*', reason: 'r', by: 'lea', time: '' }];
    expect(headline(overview({ stops })).title).toBe('Everything is stopped');
  });
});

describe('words', () => {
  it('names outcomes, also unknown ones', () => {
    expect(outcome({ kind: 'decision', decision: 'deny' })).toEqual({
      tone: 'bad',
      label: 'Blocked',
    });
    expect(outcome({ kind: 'injection', decision: 'allow' }).label).toBe('Injection');
    expect(outcome({ kind: 'new_kind', decision: null }).label).toBe('new_kind');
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
  const session = (id: string, change: Partial<SessionData>) =>
    ({
      id,
      objective: 'Fix the tests',
      agent: 'claude-code',
      started_at: '2026-01-01T10:00:00Z',
      ended_at: null,
      status: 'completed',
      total_cost_usd: 0,
      total_actions: 0,
      final_drift_score: null,
      ...change,
    }) as SessionData;
  const list = [
    session('a', { total_cost_usd: 1, final_drift_score: 90 }),
    session('b', { total_cost_usd: 3, started_at: '2026-01-02T10:00:00Z', status: 'recording' }),
    session('c', { objective: 'Write docs', agent: 'codex', final_drift_score: 20 }),
  ];
  const ids = (words: string, status: 'all' | 'recording', sort: 'date' | 'cost' | 'drift') =>
    filterSessions(list, { words, status, sort })
      .map((s) => s.id)
      .join('');

  it('filters and sorts', () => {
    expect(ids('', 'all', 'date')[0]).toBe('b');
    expect(ids('', 'all', 'cost')).toBe('bac');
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
