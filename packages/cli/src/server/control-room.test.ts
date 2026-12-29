import { DEFAULT_GOVERNOR_POLICY, type GovernorPolicy } from '@mklamine/hawkeye-core/governor';
import { describe, expect, it } from 'vitest';
import { autonomy, nextStep, posture, roomState, type RoomFacts } from './control-room.js';

const facts = (changes: Partial<RoomFacts> = {}): RoomFacts => ({
  frozen: null,
  stopped: null,
  audit: { ok: true, entries: 3, problem: null },
  settingsProblem: null,
  untrusted: [],
  failMode: 'closed',
  hooks: [{ target: 'claude', guards: true, failsClosed: true, problem: null }],
  shims: [{ tool: 'kubectl', found: true }],
  policy: {
    mode: 'enforce',
    version: 2,
    by: 'lea',
    time: '2026-01-02T00:00:00.000Z',
    signedBy: null,
    altered: null,
    twoPeople: [],
  },
  approvers: ['lea'],
  pending: 0,
  contained: { count: 0, last: null, supported: true },
  admission: { count: 0, last: null },
  team: null,
  monitor: true,
  alerts: 1,
  outboxFailing: 0,
  honeytokens: 2,
  inventoryAccepted: true,
  wouldHold: 0,
  resumed: null,
  ...changes,
});
const order = { target: '*', reason: 'test', by: 'omar', time: '2026-01-03T00:00:00.000Z' };
const observing = { ...facts().policy, mode: 'observe' as const };

describe('roomState', () => {
  it('is protected when agents are checked and the policy blocks', () => {
    expect(roomState(facts())).toMatchObject({
      level: 'protected',
      since: '2026-01-02T00:00:00.000Z',
    });
    // A freeze that ended is what explains the state, when it is later than the policy.
    expect(roomState(facts({ resumed: '2026-01-05T00:00:00.000Z' })).since).toContain('01-05');
  });

  it('never says protected when infrastructure is only watched', () => {
    expect(roomState(facts({ policy: observing })).level).toBe('observing');
    // Without shims there is nothing to observe, and the text says it.
    const hooksOnly = roomState(facts({ policy: observing, shims: [] }));
    expect(hooksOnly.level).toBe('protected');
    expect(hooksOnly.reason).toMatch(/not governed/);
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
      { hooks: [{ target: 'claude', guards: true, failsClosed: true, problem: 'gone' }] },
      { policy: { ...facts().policy, altered: 'the policy in force was removed' } },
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
    expect(item({ shims: [] }, 'governor')).toMatchObject({ state: 'off' });
    expect(item({ alerts: 0 }, 'alerts').state).toBe('off');
    expect(item({}, 'contained')).toMatchObject({ state: 'off' });
    expect(item({ hooks: [] }, 'hooks').command).toContain('hooks install');
    expect(item({ alerts: 2, outboxFailing: 1 }, 'alerts').state).toBe('problem');
  });

  it('says that two people cannot be asked when only one exists', () => {
    const policy = { ...facts().policy, twoPeople: ['production'] };
    expect(item({ policy }, 'approvers')).toMatchObject({ state: 'partial' });
    expect(item({ policy }, 'approvers').gap).toContain('one answer is enough');
    expect(item({ policy, approvers: ['lea', 'omar'] }, 'approvers').state).toBe('on');
  });
});

describe('nextStep', () => {
  it('starts with what is broken, then who waits, then what is missing', () => {
    const step = (changes: Partial<RoomFacts>) => nextStep(facts(changes));
    expect(step({ audit: { ok: false, entries: 1, problem: null }, pending: 2 }).page).toBe(
      '/journal',
    );
    expect(step({ pending: 2, frozen: order }).title).toBe('Answer 2 requests');
    expect(step({ policy: observing, wouldHold: 4 }).why).toContain('4 commands');
    expect(step({ approvers: [] }).command).toContain('approvers add');
    expect(step({}).title).toBe('Nothing to do');
  });
});

describe('autonomy', () => {
  const policy = (changes: Partial<GovernorPolicy>): GovernorPolicy => ({
    ...DEFAULT_GOVERNOR_POLICY,
    mode: 'enforce',
    ...changes,
  });
  const writes = (write: 'allow' | 'approve' | 'deny') =>
    policy({ defaults: { ...DEFAULT_GOVERNOR_POLICY.defaults, write } });

  it('has no level while the policy only observes', () => {
    expect(autonomy(DEFAULT_GOVERNOR_POLICY, 'bot').level).toBeNull();
  });

  it('reads the level from what the policy would answer', () => {
    expect(autonomy(writes('allow'), 'bot').level).toBe(2);
    expect(autonomy(writes('approve'), 'bot').level).toBe(1);
    const limited = policy({ agents: { bot: { effects: ['read'] } } });
    expect(autonomy(limited, 'bot').level).toBe(0);
    expect(autonomy(limited, 'other').level).toBe(2);
  });

  it('follows a passport that gives less', () => {
    const passport = {
      format: 'hawkeye-passport' as const,
      version: 1 as const,
      id: '00000000',
      agent: 'bot',
      owner: 'lea',
      mandate: 'read',
      issued: '',
      expires: '',
      effects: ['read' as const],
    };
    expect(autonomy(writes('allow'), 'bot', passport).level).toBe(0);
  });
});
