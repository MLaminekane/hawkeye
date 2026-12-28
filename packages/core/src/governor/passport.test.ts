import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  chainProblem,
  DEFAULT_GOVERNOR_POLICY,
  govern,
  passportLimits,
  signPassport,
  widerThan,
  type Passport,
} from './index.js';

const { privateKey } = generateKeyPairSync('ed25519');
const NOW = Date.parse('2026-12-28T12:00:00Z');
const make = (more: Partial<Passport> = {}): Passport => ({
  format: 'hawkeye-passport',
  version: 1,
  id: 'aaaaaaaa',
  agent: 'claude-code',
  owner: 'lea',
  mandate: 'fix the build',
  issued: '2026-12-28T11:00:00Z',
  expires: '2026-12-28T20:00:00Z',
  ...more,
});
const signed = (p: Passport) => signPassport(p, privateKey);

describe('passport', () => {
  const parent = make({
    tools: ['kubectl', 'mcp__github__*'],
    effects: ['read', 'write'],
    budget: 5,
  });
  const child = make({
    id: 'bbbbbbbb',
    agent: 'reviewer',
    parent: 'aaaaaaaa',
    tools: ['mcp__github__get_file'],
    effects: ['read'],
    budget: 1,
  });

  it('accepts a chain that narrows', () => {
    expect(widerThan(child, parent)).toBeNull();
    expect(chainProblem([signed(parent), signed(child)], NOW)).toBeNull();
  });

  it('refuses everything that would give more', () => {
    for (const more of [
      { tools: ['aws'] },
      { tools: ['*'] },
      { tools: undefined },
      { effects: ['read', 'destructive'] },
      { effects: undefined },
      { budget: 6 },
      { budget: undefined },
      { owner: 'omar' },
      { expires: '2027-01-01T00:00:00Z' },
    ] as Partial<Passport>[]) {
      const wide = { ...child, ...more };
      expect([more, widerThan(wide, parent)]).not.toEqual([more, null]);
      // Even signed by the right key.
      expect(chainProblem([signed(parent), signed(wide)], NOW)).toContain('bbbbbbbb');
    }
  });

  it('notices a change, another key, a missing link and the end', () => {
    const good = signed(parent);
    expect(chainProblem([], NOW)).toContain('no passport');
    expect(chainProblem([{ ...good, passport: { ...parent, budget: 500 } }], NOW)).toContain(
      'was changed',
    );
    const other = signPassport(parent, generateKeyPairSync('ed25519').privateKey);
    expect(chainProblem([other], NOW, good.key)).toContain('another machine');
    expect(chainProblem([signed(child)], NOW)).toContain('does not follow');
    expect(chainProblem([good], Date.parse('2026-12-28T20:00:00Z'))).toContain('expired');
    expect(chainProblem([signed(make({ expires: 'never' }))], NOW)).toContain('expired');
  });

  it('limits what the governor accepts', () => {
    const policy = { ...DEFAULT_GOVERNOR_POLICY, passports: 'required' as const };
    const ask = (passport: Passport | null, tool: string, effect: 'read' | 'write') =>
      govern(policy, {
        classification: {
          tool,
          effect,
          verb: 'x',
          resources: [],
          reasons: [],
          hints: {},
          files: [],
        },
        target: { environment: 'development', assumed: false, facts: {} },
        agent: 'claude-code',
        passport,
      });
    expect(ask(null, 'kubectl', 'read').decision).toBe('allow');
    expect(ask(null, 'kubectl', 'write')).toMatchObject({ decision: 'deny', source: 'passports' });
    expect(ask(parent, 'kubectl', 'write').decision).toBe('allow');
    expect(ask(parent, 'aws', 'write')).toMatchObject({
      decision: 'deny',
      source: 'passport aaaaaaaa',
    });
    expect(ask(make({ environments: ['staging'] }), 'kubectl', 'write').decision).toBe('deny');
    expect(passportLimits(make(), 'aws')).toEqual({});
  });
});
