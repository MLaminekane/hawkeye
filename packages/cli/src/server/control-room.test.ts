import { describe, expect, it } from 'vitest';
import { nextStep, posture, roomState, type RoomFacts } from './control-room.js';

const facts = (changes: Partial<RoomFacts> = {}): RoomFacts => ({
  frozen: null,
  stopped: null,
  audit: { ok: true, entries: 3, problem: null },
  settingsProblem: null,
  untrusted: [],
  failMode: 'closed',
  hooks: [{ target: 'claude', everywhere: true, guards: true, failsClosed: true, problem: null }],
  agentsHere: ['claude'],
  approvers: ['lea'],
  pending: 0,
  monitor: true,
  alerts: 1,
  outboxFailing: 0,
  honeytokens: 2,
  resumed: null,
  ...changes,
});
const order = { target: '*', reason: 'test', by: 'omar', time: '2026-01-03T00:00:00.000Z' };

describe('roomState', () => {
  it('is protected when every agent of the machine is checked', () => {
    expect(roomState(facts())).toMatchObject({ level: 'protected', since: null });
    // A freeze that ended explains since when.
    expect(roomState(facts({ resumed: '2026-01-05T00:00:00.000Z' })).since).toContain('01-05');
  });

  it('never says protected when another agent is not checked', () => {
    const state = roomState(facts({ agentsHere: ['claude', 'codex'] }));
    expect(state).toMatchObject({ level: 'partial' });
    expect(state.reason).toContain('Codex');
  });

  it('says frozen, by whom and since when', () => {
    expect(roomState(facts({ frozen: order }))).toMatchObject({
      level: 'frozen',
      reason: expect.stringContaining('omar') as string,
      since: order.time,
    });
  });

  it('is degraded, without an invented date, when a protection is broken', () => {
    for (const broken of [
      { audit: { ok: false, entries: 3, problem: 'Entry 2 was changed' } },
      { hooks: [] },
      {
        hooks: [
          { target: 'claude', everywhere: true, guards: true, failsClosed: true, problem: 'gone' },
        ],
      },
      { settingsProblem: 'config.json is damaged' },
    ])
      expect(roomState(facts(broken))).toMatchObject({ level: 'degraded', since: null });
    // A freeze does not hide a log that was rewritten.
    expect(
      roomState(facts({ frozen: order, audit: { ok: false, entries: 0, problem: null } })).level,
    ).toBe('degraded');
  });
});

describe('posture', () => {
  const item = (changes: Partial<RoomFacts>, id: string) =>
    posture(facts(changes)).find((p) => p.id === id)!;

  it('shows what is off as off, with the way to turn it on', () => {
    expect(item({ alerts: 0 }, 'alerts').state).toBe('off');
    expect(item({ hooks: [] }, 'hooks').command).toContain('hooks install');
    expect(item({ alerts: 2, outboxFailing: 1 }, 'alerts').state).toBe('problem');
    expect(item({ approvers: [] }, 'approvers').state).toBe('partial');
  });

  it('never calls the agents checked when some of their actions are not', () => {
    const [hook] = facts().hooks;
    const hooks = (changes: Partial<RoomFacts>) => item(changes, 'hooks');
    expect(hooks({})).toMatchObject({ state: 'on' });
    expect(hooks({}).gap).toBeUndefined();
    const partly = (changes: Partial<RoomFacts>, why: RegExp) => {
      expect(hooks(changes).state).toBe('partial');
      expect(hooks(changes).gap).toMatch(why);
    };
    // Codex has no hook file at all: nothing else would name it.
    partly({ agentsHere: ['claude', 'codex'] }, /^Codex: no working hook/);
    partly({ failMode: 'open' }, /failMode is open/);
    partly({ hooks: [{ ...hook!, failsClosed: false }] }, /Claude Code runs the action anyway/);
    const local = { ...hook!, everywhere: false };
    partly({ hooks: [local] }, /Claude Code: only in this project/);
    expect(hooks({ hooks: [local] }).command).toContain('--scope user');
    // A hook for every project that does not guard covers nothing.
    partly({ hooks: [local, { ...hook!, guards: false }] }, /only in this project/);
  });
});

describe('nextStep', () => {
  it('starts with what is broken, then who waits, then what is missing', () => {
    const step = (changes: Partial<RoomFacts>) => nextStep(facts(changes));
    expect(step({ audit: { ok: false, entries: 1, problem: null }, pending: 2 }).page).toBe(
      '/journal',
    );
    expect(step({ pending: 2, frozen: order }).title).toBe('Answer 2 requests');
    expect(step({ approvers: [] }).command).toContain('approvers add');
    expect(step({}).title).toBe('Nothing to do');
  });
});
