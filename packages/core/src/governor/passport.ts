/**
 * The passport of an agent: who sent it, to do what, with which rights, until when. Signed, so that
 * it can be shown to somebody else, and chained: a person gives one to an agent, which can give a
 * narrower one to a sub-agent.
 */

import { createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { globMatch } from './args.js';
import { publicKeyText } from './journal.js';
import { stable } from './stable.js';
import { EFFECTS, type AgentLimits, type Effect } from './types.js';

export interface PassportRights {
  /** Governed tools, and MCP tools such as `mcp__github__*`. Everything when left out. */
  tools?: string[];
  environments?: string[];
  effects?: Effect[];
  /** Dollars, with everything its sub-agents spend. */
  budget?: number;
}

export interface Passport extends PassportRights {
  format: 'hawkeye-passport';
  version: 1;
  id: string;
  agent: string;
  /** The person who answers for it. The same along a chain. */
  owner: string;
  mandate: string;
  /** Declared, never verified. */
  model?: string;
  issued: string;
  expires: string;
  parent?: string;
}

export interface SignedPassport {
  passport: Passport;
  key: string;
  signature: string;
}

export function signPassport(passport: Passport, key: KeyObject): SignedPassport {
  return {
    passport,
    key: publicKeyText(createPublicKey(key)),
    signature: sign(null, Buffer.from(stable(passport)), key).toString('base64'),
  };
}

/** Checks a chain, from the passport of a person to the last sub-agent. Null when it is valid. */
export function chainProblem(
  chain: SignedPassport[],
  now: number,
  expectedKey?: string,
): string | null {
  if (chain.length === 0) return 'there is no passport';
  for (const [index, { passport, key, signature }] of chain.entries()) {
    const name = `passport ${passport.id}`;
    if (passport.format !== 'hawkeye-passport' || passport.version !== 1)
      return 'this is not a passport';
    if (key !== (expectedKey ?? chain[0]!.key)) return `${name} was signed by another machine`;
    const publicKey = createPublicKey({
      key: Buffer.from(key, 'base64'),
      type: 'spki',
      format: 'der',
    });
    if (!verify(null, Buffer.from(stable(passport)), publicKey, Buffer.from(signature, 'base64')))
      return `${name} was changed`;
    if (!(Date.parse(passport.expires) > now)) return `${name} expired on ${passport.expires}`;
    const parent = chain[index - 1]?.passport;
    if (passport.parent !== parent?.id) return `${name} does not follow the one before`;
    const wider = parent ? widerThan(passport, parent) : null;
    if (wider) return `${name}: ${wider}`;
  }
  return null;
}

/** What a passport gives that its parent does not have. Null when it only narrows. */
export function widerThan(child: Passport, parent: Passport): string | null {
  const list = (
    name: 'tools' | 'environments' | 'effects',
    covers: (have: string, want: string) => boolean,
  ): string | null => {
    const have = parent[name] as string[] | undefined;
    const want = child[name] as string[] | undefined;
    if (!have) return null;
    if (!want) return `${name} must be named: the parent only has ${have.join(', ')}`;
    const extra = want.find((w) => !have.some((h) => covers(h, w)));
    return extra ? `${extra} is not in the ${name} of its parent` : null;
  };
  const same = (a: string, b: string): boolean => a === b;
  return (
    list('tools', (have, want) => globMatch(want, have)) ??
    list('environments', same) ??
    list('effects', same) ??
    (child.owner !== parent.owner ? 'another person answers for its parent' : null) ??
    (Date.parse(child.expires) > Date.parse(parent.expires)
      ? 'it lasts longer than its parent'
      : null) ??
    (parent.budget !== undefined && (child.budget ?? Infinity) > parent.budget
      ? `its budget is above the $${parent.budget} of its parent`
      : null)
  );
}

/** Same shape as the limits of the policy. A tool can be a pattern, unlike there. */
export function passportLimits(passport: Passport, tool: string): AgentLimits {
  return {
    ...(passport.tools
      ? { tools: passport.tools.some((t) => globMatch(tool, t)) ? [tool] : [] }
      : {}),
    ...(passport.environments ? { environments: passport.environments } : {}),
    ...(passport.effects ? { effects: passport.effects } : {}),
  };
}

export function readRights(raw: PassportRights): string[] {
  const errors: string[] = [];
  for (const effect of raw.effects ?? [])
    if (!EFFECTS.includes(effect)) errors.push(`${effect} is not one of ${EFFECTS.join(', ')}`);
  if (raw.budget !== undefined && !(raw.budget >= 0)) errors.push('the budget must be a number');
  for (const name of ['tools', 'environments', 'effects'] as const)
    if (raw[name]?.length === 0) errors.push(`${name} is empty`);
  return errors;
}
