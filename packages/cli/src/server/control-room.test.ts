import { DEFAULT_GOVERNOR_POLICY, type GovernorPolicy } from '@mklamine/hawkeye-core/governor';
import { describe, expect, it } from 'vitest';
import {
  autonomy,
  coverage,
  nextStep,
  posture,
  roomState,
  setup,
  type RoomFacts,
} from './control-room.js';

const facts = (changes: Partial<RoomFacts> = {}): RoomFacts => ({
  frozen: null,
  stopped: null,
  audit: { ok: true, entries: 3, problem: null },
  settingsProblem: null,
  untrusted: [],
  failMode: 'closed',
  hooks: [{ target: 'claude', everywhere: true, guards: true, failsClosed: true, problem: null }],
  agentsHere: ['claude'],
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
  machine: { watching: true, watched: 1, open: [] },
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
    // Without shims the mode does not matter: nothing asks the policy.
    for (const policy of [observing, facts().policy]) {
      const hooksOnly = roomState(facts({ policy, shims: [] }));
      expect(hooksOnly.level).toBe('partial');
      expect(hooksOnly.title).toContain('Only the hooks');
      expect(hooksOnly.reason).toMatch(/not governed/);
    }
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

describe('coverage', () => {
  const state = (changes: Partial<RoomFacts>, id: string) =>
    coverage(facts(changes)).covers.find((c) => c.id === id)!.state;

  it('only calls held what can really be stopped', () => {
    expect(state({}, 'infrastructure')).toBe('held');
    expect(state({ policy: observing }, 'infrastructure')).toBe('watched');
    expect(state({ shims: [] }, 'infrastructure')).toBe('none');
    expect(state({ shims: [{ tool: 'kubectl', found: false }] }, 'infrastructure')).toBe('none');
    expect(state({ hooks: [] }, 'actions')).toBe('none');
    expect(state({}, 'programs')).toBe('none');
    const admission = { count: 3, last: null };
    expect(state({ admission }, 'cluster')).toBe('held');
    expect(state({ admission, policy: observing }, 'cluster')).toBe('watched');
  });

  it('says what the policy does today', () => {
    expect(coverage(facts()).mode).toContain('for real');
    expect(coverage(facts({ policy: observing })).mode).toContain('holds nothing');
    expect(coverage(facts({ shims: [] })).mode).toContain('decides about nothing');
  });

  it('always names blind spots, also when everything is on', () => {
    expect(coverage(facts()).blind.length).toBeGreaterThan(1);
    const codex = {
      target: 'codex',
      everywhere: true,
      guards: true,
      failsClosed: false,
      problem: null,
    };
    const claude = {
      target: 'claude',
      everywhere: true,
      guards: false,
      failsClosed: false,
      problem: null,
    };
    const blind = coverage(facts({ hooks: [codex, claude], failMode: 'open' })).blind.join('\n');
    expect(blind).toMatch(/Claude Code: no working hook/);
    expect(blind).toMatch(/Codex runs the action anyway/);
    expect(blind).toMatch(/failMode is open/);
  });

  it('says when the other projects, or another agent, are not checked', () => {
    const [hook] = facts().hooks;
    const about = (changes: Partial<RoomFacts>) => {
      const { covers, blind } = coverage(facts(changes));
      return { actions: covers[0]!.detail, blind: blind.join('\n') };
    };
    const local = about({ hooks: [{ ...hook!, everywhere: false }] });
    expect(local.actions).toContain('Claude Code: only in this project');
    expect(local.blind).toContain('Your other projects');
    // A hook for every project that does not work covers nothing.
    const broken = { ...hook!, problem: 'gone' };
    expect(about({ hooks: [{ ...hook!, everywhere: false }, broken] }).blind).toContain(
      'Your other',
    );
    expect(about({}).actions).not.toContain('only in this project');
    expect(about({}).blind).not.toContain('Your other projects');
    // Codex has no hook file at all: nothing else would name it.
    expect(about({ agentsHere: ['claude', 'codex'] }).blind).toContain('Codex: no working hook');
  });
});

describe('setup', () => {
  const states = (changes: Partial<RoomFacts>) =>
    setup(facts(changes)).map(({ id, state }) => `${id}:${state}`);

  it('watches first, knows who answers, and leaves the last step to a person', () => {
    const first = { ...observing, version: null };
    expect(states({ hooks: [], shims: [], policy: first, approvers: [] })).toEqual([
      'hooks:next',
      'shims:later',
      'policy:later',
      'approvers:later',
      'simulate:later',
      'enforce:later',
    ]);
    expect(states({ shims: [], policy: observing })[1]).toBe('shims:next');
    expect(states({ policy: observing, approvers: [] })[3]).toBe('approvers:next');
    expect(states({ policy: observing }).slice(3)).toEqual([
      'approvers:done',
      'simulate:next',
      'enforce:later',
    ]);
    expect(states({}).every((step) => step.endsWith(':done'))).toBe(true);
  });

  it('does not call an altered policy applied', () => {
    expect(states({ policy: { ...facts().policy, altered: 'removed' } })).toContain('policy:next');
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
    // Who answers comes before a policy that asks.
    expect(step({ approvers: [], policy: observing }).command).toContain('approvers add');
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
